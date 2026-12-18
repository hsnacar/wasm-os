package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

type vpsTunnel struct {
	Port      int       `json:"tunnelPort"`
	Host      string    `json:"host"`
	SSHPort   int       `json:"sshPort"`
	SSHUser   string    `json:"sshUser"`
	RemoteDir string    `json:"remoteDir"`
	StartedAt time.Time `json:"startedAt"`
	listener  net.Listener
	client    *ssh.Client
}

var (
	tunnelsMu sync.Mutex
	tunnels   = map[int]*vpsTunnel{}
)

type vpsDeployReq struct {
	Host       string `json:"host"`
	SSHPort    int    `json:"sshPort"`
	SSHUser    string `json:"sshUser"`
	Password   string `json:"password"`
	PrivateKey string `json:"privateKey"`
	TunnelPort int    `json:"tunnelPort"`
	RemoteDir  string `json:"remoteDir"`
}

func dialSSH(req vpsDeployReq) (*ssh.Client, error) {
	if req.SSHPort <= 0 {
		req.SSHPort = 22
	}
	if strings.TrimSpace(req.SSHUser) == "" {
		req.SSHUser = "ubuntu"
	}
	var auths []ssh.AuthMethod
	if strings.TrimSpace(req.PrivateKey) != "" {
		signer, err := ssh.ParsePrivateKey([]byte(req.PrivateKey))
		if err != nil {
			return nil, fmt.Errorf("invalid private key: %w", err)
		}
		auths = append(auths, ssh.PublicKeys(signer))
	}
	if req.Password != "" {
		auths = append(auths, ssh.Password(req.Password))
	}
	if len(auths) == 0 {
		return nil, fmt.Errorf("SSH password or private key is required")
	}

	cfg := &ssh.ClientConfig{
		User:            req.SSHUser,
		Auth:            auths,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         12 * time.Second,
	}
	addr := net.JoinHostPort(strings.TrimSpace(req.Host), fmt.Sprintf("%d", req.SSHPort))
	return ssh.Dial("tcp", addr, cfg)
}

func runSSHCommand(client *ssh.Client, cmd string, stdin io.Reader) (string, error) {
	sess, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer sess.Close()
	if stdin != nil {
		sess.Stdin = stdin
	}
	var out bytes.Buffer
	sess.Stdout = &out
	sess.Stderr = &out
	err = sess.Run(cmd)
	return strings.TrimSpace(out.String()), err
}

func packWebTarGz(rootDir string) ([]byte, error) {
	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gw)

	err := filepath.Walk(rootDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(rootDir, p)
		if err != nil || rel == "." {
			return nil
		}
		hdr, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return err
		}
		hdr.Name = filepath.ToSlash(rel)
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			f, err := os.Open(p)
			if err != nil {
				return err
			}
			_, copyErr := io.Copy(tw, f)
			_ = f.Close()
			if copyErr != nil {
				return copyErr
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := gw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func closeTunnelLocked(port int) {
	if t, ok := tunnels[port]; ok {
		if t.listener != nil {
			_ = t.listener.Close()
		}
		if t.client != nil {
			_ = t.client.Close()
		}
		delete(tunnels, port)
	}
}

func startSSHTunnel(port int, req vpsDeployReq, remoteDir string, client *ssh.Client) error {
	tunnelsMu.Lock()
	closeTunnelLocked(port)
	ln, err := net.Listen("tcp", fmt.Sprintf("0.0.0.0:%d", port))
	if err != nil {
		tunnelsMu.Unlock()
		return err
	}
	t := &vpsTunnel{
		Port:      port,
		Host:      req.Host,
		SSHPort:   req.SSHPort,
		SSHUser:   req.SSHUser,
		RemoteDir: remoteDir,
		StartedAt: time.Now(),
		listener:  ln,
		client:    client,
	}
	tunnels[port] = t
	tunnelsMu.Unlock()

	// Automatically close listener & clean up map if the underlying SSH session drops
	go func() {
		_ = client.Wait()
		tunnelsMu.Lock()
		if cur, ok := tunnels[port]; ok && cur == t {
			closeTunnelLocked(port)
		}
		tunnelsMu.Unlock()
	}()

	go func() {
		for {
			localConn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(lc net.Conn) {
				defer lc.Close()
				remoteConn, err := client.Dial("tcp", "127.0.0.1:18080")
				if err != nil {
					return
				}
				defer remoteConn.Close()
				var wg sync.WaitGroup
				wg.Add(2)
				go func() { defer wg.Done(); _, _ = io.Copy(remoteConn, lc) }()
				go func() { defer wg.Done(); _, _ = io.Copy(lc, remoteConn) }()
				wg.Wait()
			}(localConn)
		}
	}()
	return nil
}

func handleVPSDeploy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req vpsDeployReq
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 256*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.Host) == "" {
		writeErr(w, http.StatusBadRequest, "VPS host is required")
		return
	}
	if req.SSHPort <= 0 {
		req.SSHPort = 22
	}
	if strings.TrimSpace(req.SSHUser) == "" {
		req.SSHUser = "ubuntu"
	}
	if req.TunnelPort <= 0 {
		req.TunnelPort = 9091
	}
	remoteDir := strings.TrimSpace(req.RemoteDir)
	if remoteDir == "" {
		if req.SSHUser == "root" {
			remoteDir = "/root/wasmos"
		} else {
			remoteDir = "/home/" + req.SSHUser + "/wasmos"
		}
	}

	client, err := dialSSH(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "SSH connection failed: "+err.Error())
		return
	}

	// 1. Prepare remote directory
	if out, err := runSSHCommand(client, fmt.Sprintf("mkdir -p %q/web", remoteDir), nil); err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("mkdir failed: %v (%s)", err, out))
		return
	}

	// 2. Upload server binary
	exePath, err := os.Executable()
	if err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, "cannot locate server binary: "+err.Error())
		return
	}
	binFile, err := os.Open(exePath)
	if err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, "cannot read server binary: "+err.Error())
		return
	}
	_, upErr := runSSHCommand(client, fmt.Sprintf("cat > %q/server.new && chmod +x %q/server.new", remoteDir, remoteDir), binFile)
	_ = binFile.Close()
	if upErr != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, "binary upload failed: "+upErr.Error())
		return
	}

	// 3. Upload web/ bundle
	webTar, err := packWebTarGz(webRoot)
	if err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, "web pack failed: "+err.Error())
		return
	}
	if out, err := runSSHCommand(client, fmt.Sprintf("tar -xzf - -C %q/web", remoteDir), bytes.NewReader(webTar)); err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("web upload failed: %v (%s)", err, out))
		return
	}

	// 4. Restart remote server on 127.0.0.1:18080 (use [s]erver so pgrep never matches sh -c itself)
	startCmd := fmt.Sprintf(
		`for p in $(pgrep -f %q 2>/dev/null || true); do kill "$p" 2>/dev/null || true; done; sleep 1; mv %q/server.new %q/server && cd %q && WORKSPACE_DIR=/ WEB_DIR=%q/web BIND_ADDR=127.0.0.1:18080 PROFILE_FILE=%q/profile.json nohup %q/server > %q/wasmos.log 2>&1 < /dev/null &`,
		remoteDir+"/[s]erver", remoteDir, remoteDir, remoteDir, remoteDir, remoteDir, remoteDir, remoteDir,
	)
	if out, err := runSSHCommand(client, startCmd, nil); err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("remote start failed: %v (%s)", err, out))
		return
	}

	// 5. Wait for remote 127.0.0.1:18080 to become reachable through SSH
	var ready bool
	for i := 0; i < 12; i++ {
		c, derr := client.Dial("tcp", "127.0.0.1:18080")
		if derr == nil {
			_ = c.Close()
			ready = true
			break
		}
		time.Sleep(350 * time.Millisecond)
	}
	if !ready {
		_ = client.Close()
		writeErr(w, http.StatusBadGateway, "remote agent did not open 127.0.0.1:18080 in time")
		return
	}

	// 6. Start in-process SSH tunnel on tunnelPort
	if err := startSSHTunnel(req.TunnelPort, req, remoteDir, client); err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, "tunnel listen failed: "+err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"tunnelPort": req.TunnelPort,
		"remoteDir":  remoteDir,
		"endpoint":   fmt.Sprintf("http://localhost:%d", req.TunnelPort),
	})
}

func handleVPSTunnels(w http.ResponseWriter, r *http.Request) {
	tunnelsMu.Lock()
	defer tunnelsMu.Unlock()
	list := make([]*vpsTunnel, 0, len(tunnels))
	for _, t := range tunnels {
		list = append(list, t)
	}
	writeJSON(w, http.StatusOK, map[string]any{"tunnels": list})
}

func handleVPSDisconnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		TunnelPort int `json:"tunnelPort"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	tunnelsMu.Lock()
	closeTunnelLocked(req.TunnelPort)
	tunnelsMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
