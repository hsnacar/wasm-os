package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

type vpsTunnel struct {
	Key       string    `json:"key"`
	Host      string    `json:"host"`
	SSHPort   int       `json:"sshPort"`
	SSHUser   string    `json:"sshUser"`
	RemoteDir string    `json:"remoteDir"`
	StartedAt time.Time `json:"startedAt"`
	client    *ssh.Client
	proxy     *httputil.ReverseProxy
}

var (
	tunnelsMu sync.Mutex
	tunnels   = map[string]*vpsTunnel{}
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
		// Fallback to local user's default SSH keys (~/.ssh/id_ed25519, id_rsa)
		if home, err := os.UserHomeDir(); err == nil {
			for _, name := range []string{"id_ed25519", "id_rsa"} {
				if keyBytes, kerr := os.ReadFile(filepath.Join(home, ".ssh", name)); kerr == nil {
					if signer, serr := ssh.ParsePrivateKey(keyBytes); serr == nil {
						auths = append(auths, ssh.PublicKeys(signer))
					}
				}
			}
		}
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

func makeTunnelKey(req vpsDeployReq) string {
	user := strings.TrimSpace(req.SSHUser)
	if user == "" {
		user = "ubuntu"
	}
	port := req.SSHPort
	if port <= 0 {
		port = 22
	}
	raw := fmt.Sprintf("%s_%s_%d", user, strings.TrimSpace(req.Host), port)
	return strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, raw)
}

func closeTunnelLocked(key string) {
	if t, ok := tunnels[key]; ok {
		if t.client != nil {
			_ = t.client.Close()
		}
		delete(tunnels, key)
	}
}

func registerSSHTunnel(req vpsDeployReq, remoteDir string, client *ssh.Client) string {
	key := makeTunnelKey(req)
	target, _ := url.Parse("http://127.0.0.1:18080")
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return client.Dial("tcp", "127.0.0.1:18080")
		},
	}

	tunnelsMu.Lock()
	closeTunnelLocked(key)
	t := &vpsTunnel{
		Key:       key,
		Host:      req.Host,
		SSHPort:   req.SSHPort,
		SSHUser:   req.SSHUser,
		RemoteDir: remoteDir,
		StartedAt: time.Now(),
		client:    client,
		proxy:     proxy,
	}
	tunnels[key] = t
	tunnelsMu.Unlock()

	// Automatically send SSH keepalives every 25s and clean up if SSH session drops
	go func() {
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		done := make(chan struct{})
		go func() {
			_ = client.Wait()
			close(done)
		}()
		for {
			select {
			case <-done:
				tunnelsMu.Lock()
				if cur, ok := tunnels[key]; ok && cur == t {
					closeTunnelLocked(key)
				}
				tunnelsMu.Unlock()
				return
			case <-ticker.C:
				_, _, _ = client.SendRequest("keepalive@openssh.com", true, nil)
			}
		}
	}()
	return key
}

func findLinuxServerBinary() (string, error) {
	if p := strings.TrimSpace(os.Getenv("WASMOS_LINUX_BIN")); p != "" {
		if _, err := os.Stat(p); err == nil {
			return p, nil
		}
	}
	exePath, err := os.Executable()
	if err == nil {
		if goruntime.GOOS == "linux" {
			return exePath, nil
		}
		cand := filepath.Join(filepath.Dir(exePath), "server-linux")
		if _, serr := os.Stat(cand); serr == nil {
			return cand, nil
		}
	}
	cand2 := filepath.Join(filepath.Dir(webRoot), "backend", "server-linux")
	if _, serr := os.Stat(cand2); serr == nil {
		return cand2, nil
	}
	return "", fmt.Errorf("linux server binary (server-linux) not found")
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

	// 2. Upload Linux server binary
	exePath, err := findLinuxServerBinary()
	if err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, err.Error())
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

	// 4. Install/update systemd service when available (persists across VPS reboots), with setsid fallback
	unitContent := buildSystemdUnit(req.SSHUser, remoteDir)
	unitB64 := base64Encode(unitContent)
	sudoPrefix := buildRemoteSudoPrefix(req.SSHUser, req.Password)
	startCmd := fmt.Sprintf(
		`for p in $(pgrep -f %q 2>/dev/null || true); do kill "$p" 2>/dev/null || true; done; sleep 1; mv %q/server.new %q/server; `+
			`if command -v systemctl >/dev/null 2>&1 && %s sh -c 'echo %q | base64 -d > /etc/systemd/system/wasmos.service && systemctl daemon-reload && systemctl enable wasmos.service && systemctl restart wasmos.service' 2>/dev/null; then `+
			`true; `+
			`else cd %q && (WORKSPACE_DIR=/ WEB_DIR=%q/web BIND_ADDR=127.0.0.1:18080 PROFILE_FILE=%q/profile.json setsid %q/server > %q/wasmos.log 2>&1 < /dev/null &); fi`,
		remoteDir+"/[s]erver", remoteDir, remoteDir,
		sudoPrefix, unitB64,
		remoteDir, remoteDir, remoteDir, remoteDir, remoteDir,
	)
	sess, err := client.NewSession()
	if err != nil {
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, "ssh session failed: "+err.Error())
		return
	}
	if err := sess.Start(startCmd); err != nil {
		_ = sess.Close()
		_ = client.Close()
		writeErr(w, http.StatusInternalServerError, "remote start failed: "+err.Error())
		return
	}
	doneWait := make(chan error, 1)
	go func() { doneWait <- sess.Wait() }()
	select {
	case <-doneWait:
	case <-time.After(4 * time.Second):
	}
	_ = sess.Close()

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

	// 6. Register in-memory SSH tunnel (zero extra local ports)
	key := registerSSHTunnel(req, remoteDir, client)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"key":       key,
		"remoteDir": remoteDir,
		"proxyPath": "/vps-tunnel/" + key,
	})
}

func handleVPSConnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req vpsDeployReq
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 64*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.Host) == "" {
		writeErr(w, http.StatusBadRequest, "VPS host is required")
		return
	}
	client, err := dialSSH(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "SSH connection failed: "+err.Error())
		return
	}
	c, derr := client.Dial("tcp", "127.0.0.1:18080")
	if derr != nil {
		_ = client.Close()
		writeErr(w, http.StatusBadGateway, "remote agent not reachable on 127.0.0.1:18080: "+derr.Error())
		return
	}
	_ = c.Close()

	key := registerSSHTunnel(req, "", client)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"key":       key,
		"proxyPath": "/vps-tunnel/" + key,
	})
}

func handleVPSUninstall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req vpsDeployReq
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 64*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.Host) == "" {
		writeErr(w, http.StatusBadRequest, "VPS host is required")
		return
	}
	if strings.TrimSpace(req.SSHUser) == "" {
		req.SSHUser = "ubuntu"
	}
	remoteDir := strings.TrimSpace(req.RemoteDir)
	if remoteDir == "" {
		if req.SSHUser == "root" {
			remoteDir = "/root/wasmos"
		} else {
			remoteDir = "/home/" + req.SSHUser + "/wasmos"
		}
	}
	// Safety guard: only ever remove a dedicated .../wasmos directory
	if !strings.HasSuffix(strings.TrimRight(remoteDir, "/"), "/wasmos") {
		writeErr(w, http.StatusBadRequest, "unsafe remoteDir")
		return
	}

	client, err := dialSSH(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "SSH connection failed: "+err.Error())
		return
	}
	defer client.Close()

	sudoPrefix := buildRemoteSudoPrefix(req.SSHUser, req.Password)
	cmd := fmt.Sprintf(
		`if command -v systemctl >/dev/null 2>&1; then %s sh -c 'systemctl stop wasmos.service 2>/dev/null || true; systemctl disable wasmos.service 2>/dev/null || true; rm -f /etc/systemd/system/wasmos.service; systemctl daemon-reload 2>/dev/null || true' 2>/dev/null || true; fi; `+
			`for p in $(pgrep -f %q 2>/dev/null || true); do kill "$p" 2>/dev/null || true; done; sleep 1; rm -rf %q`,
		sudoPrefix, remoteDir+"/[s]erver", remoteDir,
	)
	if out, err := runSSHCommand(client, cmd, nil); err != nil {
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("uninstall failed: %v (%s)", err, out))
		return
	}

	tunnelsMu.Lock()
	closeTunnelLocked(makeTunnelKey(req))
	tunnelsMu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "remoteDir": remoteDir})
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
		Key     string `json:"key"`
		Host    string `json:"host"`
		SSHUser string `json:"sshUser"`
		SSHPort int    `json:"sshPort"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	key := req.Key
	if key == "" && req.Host != "" {
		key = makeTunnelKey(vpsDeployReq{Host: req.Host, SSHUser: req.SSHUser, SSHPort: req.SSHPort})
	}
	tunnelsMu.Lock()
	closeTunnelLocked(key)
	tunnelsMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleVPSTunnelProxy(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/vps-tunnel/")
	parts := strings.SplitN(rest, "/", 2)
	key := parts[0]
	if key == "" {
		writeErr(w, http.StatusBadRequest, "invalid tunnel key")
		return
	}
	tunnelsMu.Lock()
	t, ok := tunnels[key]
	tunnelsMu.Unlock()
	if !ok || t.proxy == nil {
		writeErr(w, http.StatusBadGateway, "SSH tunnel is not active")
		return
	}
	subPath := "/"
	if len(parts) == 2 {
		subPath = "/" + parts[1]
	}
	r.URL.Path = subPath
	r.Host = "127.0.0.1:18080"
	t.proxy.ServeHTTP(w, r)
}

func buildSystemdUnit(sshUser, remoteDir string) string {
	user := strings.TrimSpace(sshUser)
	if user == "" {
		user = "ubuntu"
	}
	dir := strings.TrimRight(strings.TrimSpace(remoteDir), "/")
	return fmt.Sprintf(`[Unit]
Description=WasmOS Linux Explorer Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=%s
WorkingDirectory=%s
Environment=BIND_ADDR=127.0.0.1:18080
Environment=WORKSPACE_DIR=/
Environment=PROFILE_FILE=%s/profile.json
Environment=WEB_DIR=%s/web
ExecStart=%s/server
Restart=always
RestartSec=3
StandardOutput=append:%s/wasmos.log
StandardError=append:%s/wasmos.log

[Install]
WantedBy=multi-user.target
`, user, dir, dir, dir, dir, dir, dir)
}

func buildRemoteSudoPrefix(sshUser, sshPassword string) string {
	if strings.TrimSpace(sshUser) == "root" {
		return ""
	}
	if sshPassword != "" {
		// Shell-escape single quotes by using %q via fmt.Sprintf
		return fmt.Sprintf("printf '%%s\\n' %q | sudo -S -p ''", sshPassword)
	}
	return "sudo -n"
}

func base64Encode(s string) string {
	return base64.StdEncoding.EncodeToString([]byte(s))
}
