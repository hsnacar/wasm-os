package main

import (
	"encoding/json"
	"net/http"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var validDockerNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

type dockerContainerInfo struct {
	ID     string `json:"id"`
	Names  string `json:"names"`
	Image  string `json:"image"`
	State  string `json:"state"`
	Status string `json:"status"`
	Ports  string `json:"ports"`
}

func canManageDocker(r *http.Request) (installed bool, canManage bool) {
	if _, err := exec.LookPath("docker"); err != nil {
		return false, false
	}
	if isEffectiveSuperUser(r) {
		return true, true
	}
	if runtime.GOOS == "darwin" {
		if _, err := runCmdOut(2*time.Second, "docker", "ps", "-q"); err == nil {
			return true, true
		}
	}
	eff := resolveEffectiveUser(r)
	for _, g := range getUserGroups(eff) {
		if g == "docker" {
			return true, true
		}
	}
	return true, false
}

func handleDockerList(w http.ResponseWriter, r *http.Request) {
	installed, canManage := canManageDocker(r)
	if !installed {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed":  false,
			"canManage":  false,
			"containers": []dockerContainerInfo{},
		})
		return
	}
	if !canManage {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed":  true,
			"canManage":  false,
			"containers": []dockerContainerInfo{},
		})
		return
	}

	out, err := runDocker(5*time.Second, "ps", "-a", "--format", "{{json .}}")
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed":  true,
			"canManage":  true,
			"containers": []dockerContainerInfo{},
			"error":      out,
		})
		return
	}

	containers := make([]dockerContainerInfo, 0)
	for _, ln := range strings.Split(out, "\n") {
		ln = strings.TrimSpace(ln)
		if ln == "" {
			continue
		}
		var raw struct {
			ID     string `json:"ID"`
			Names  string `json:"Names"`
			Image  string `json:"Image"`
			State  string `json:"State"`
			Status string `json:"Status"`
			Ports  string `json:"Ports"`
		}
		if json.Unmarshal([]byte(ln), &raw) == nil {
			containers = append(containers, dockerContainerInfo{
				ID:     raw.ID,
				Names:  raw.Names,
				Image:  raw.Image,
				State:  raw.State,
				Status: raw.Status,
				Ports:  raw.Ports,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"installed":  true,
		"canManage":  true,
		"containers": containers,
	})
}

func handleDockerAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	installed, canManage := canManageDocker(r)
	if !installed {
		writeErr(w, http.StatusBadRequest, "docker not installed")
		return
	}
	if !canManage {
		writeErr(w, http.StatusForbidden, "docker management permission required (sudo or docker group)")
		return
	}
	var req struct {
		ID     string `json:"id"`
		Action string `json:"action"` // start | stop | restart | pause | unpause | rm
		Force  bool   `json:"force"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 16*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	target := strings.TrimSpace(req.ID)
	if !validDockerNameRe.MatchString(target) {
		writeErr(w, http.StatusBadRequest, "invalid container id/name")
		return
	}
	allowed := map[string]bool{"start": true, "stop": true, "restart": true, "pause": true, "unpause": true, "rm": true}
	act := strings.ToLower(strings.TrimSpace(req.Action))
	if !allowed[act] {
		writeErr(w, http.StatusBadRequest, "unsupported docker action")
		return
	}
	args := []string{act}
	if act == "rm" && req.Force {
		args = append(args, "-f")
	}
	args = append(args, target)
	out, err := runDocker(15*time.Second, args...)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, out)
		return
	}
	logAudit(r, "docker_"+act, target, "")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func handleDockerLogs(w http.ResponseWriter, r *http.Request) {
	installed, canManage := canManageDocker(r)
	if !installed {
		writeErr(w, http.StatusBadRequest, "docker not installed")
		return
	}
	if !canManage {
		writeErr(w, http.StatusForbidden, "docker management permission required")
		return
	}
	target := strings.TrimSpace(r.URL.Query().Get("id"))
	if !validDockerNameRe.MatchString(target) {
		writeErr(w, http.StatusBadRequest, "invalid container id/name")
		return
	}
	out, err := runDocker(5*time.Second, "logs", "--tail", "120", target)
	if err != nil && out == "" {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": target, "logs": out})
}
