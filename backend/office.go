package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	officeContainerName = "wasmos-libreoffice"
	officeDefaultPort   = 13000
	officeDefaultImage  = "lscr.io/linuxserver/libreoffice:latest"
)

type officeStatusResp struct {
	DockerInstalled bool   `json:"dockerInstalled"`
	CanManage       bool   `json:"canManage"`
	Exists          bool   `json:"exists"`
	Running         bool   `json:"running"`
	Port            int    `json:"port"`
	Image           string `json:"image"`
	DocsDir         string `json:"docsDir"`
}

func validateOfficePort(p int) (int, error) {
	if p == 0 {
		return officeDefaultPort, nil
	}
	if p < 1024 || p > 65535 || p == 17420 || p == 18080 || p == 8080 {
		return 0, fmt.Errorf("invalid port %d (allowed: 1024-65535, excluding 17420/18080/8080)", p)
	}
	return p, nil
}

func parseOfficeInspect(out string) (exists bool, running bool, image string, port int) {
	line := strings.TrimSpace(out)
	if line == "" {
		return false, false, officeDefaultImage, officeDefaultPort
	}
	parts := strings.SplitN(line, "|", 3)
	if len(parts) < 2 {
		return false, false, officeDefaultImage, officeDefaultPort
	}
	exists = true
	running = strings.EqualFold(strings.TrimSpace(parts[0]), "true")
	image = strings.TrimSpace(parts[1])
	if image == "" {
		image = officeDefaultImage
	}
	port = officeDefaultPort
	if len(parts) == 3 {
		if p, err := strconv.Atoi(strings.TrimSpace(parts[2])); err == nil && p > 0 {
			port = p
		}
	}
	return exists, running, image, port
}

func getOfficeContainerStatus(r *http.Request) officeStatusResp {
	dockerOK, canManage := canManageDocker(r)
	resp := officeStatusResp{
		DockerInstalled: dockerOK,
		CanManage:       canManage,
		Port:            officeDefaultPort,
		Image:           officeDefaultImage,
		DocsDir:         workspaceRoot,
	}
	if !dockerOK {
		return resp
	}
	out, err := runCmdOut(
		4*time.Second,
		"docker", "inspect",
		"--format", "{{.State.Running}}|{{.Config.Image}}|{{with index .NetworkSettings.Ports \"3000/tcp\"}}{{(index . 0).HostPort}}{{end}}",
		officeContainerName,
	)
	if err == nil {
		resp.Exists, resp.Running, resp.Image, resp.Port = parseOfficeInspect(out)
	}
	return resp
}

func handleOfficeStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, getOfficeContainerStatus(r))
}

func handleOfficeAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	dockerOK, canManage := canManageDocker(r)
	if !dockerOK {
		writeErr(w, http.StatusBadRequest, "docker is not installed on this server")
		return
	}
	if !canManage {
		writeErr(w, http.StatusForbidden, "docker or superuser privileges required")
		return
	}

	var req struct {
		Action  string `json:"action"`
		Port    int    `json:"port"`
		DocsDir string `json:"docsDir"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 16*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	action := strings.TrimSpace(req.Action)
	port, err := validateOfficePort(req.Port)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	docsDir := workspaceRoot
	if strings.TrimSpace(req.DocsDir) != "" {
		resolved, serr := safePathForReq(r, req.DocsDir)
		if serr != nil {
			writeErr(w, http.StatusForbidden, serr.Error())
			return
		}
		docsDir = resolved
	}

	st := getOfficeContainerStatus(r)
	var out string
	switch action {
	case "start":
		if st.Exists {
			out, err = runCmdOut(30*time.Second, "docker", "start", officeContainerName)
		} else {
			out, err = runCmdOut(
				180*time.Second,
				"docker", "run", "-d",
				"--name", officeContainerName,
				"--restart", "unless-stopped",
				"-e", "PUID=1000",
				"-e", "PGID=1000",
				"-e", "TZ=Europe/Istanbul",
				"-p", fmt.Sprintf("127.0.0.1:%d:3000", port),
				"-v", fmt.Sprintf("%s:/config/Desktop/ServerFiles", docsDir),
				officeDefaultImage,
			)
		}
	case "stop":
		out, err = runCmdOut(20*time.Second, "docker", "stop", officeContainerName)
	case "remove":
		out, err = runCmdOut(20*time.Second, "docker", "rm", "-f", officeContainerName)
	default:
		writeErr(w, http.StatusBadRequest, "unsupported office action (start/stop/remove)")
		return
	}

	if err != nil {
		writeErr(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	logAudit(r, "office_"+action, officeContainerName, fmt.Sprintf("port=%d", port))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": getOfficeContainerStatus(r)})
}
