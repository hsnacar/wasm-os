package main

import (
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var validJailNameRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

type fail2banJailStatus struct {
	Name            string   `json:"name"`
	CurrentlyFailed int      `json:"currentlyFailed"`
	TotalFailed     int      `json:"totalFailed"`
	CurrentlyBanned int      `json:"currentlyBanned"`
	TotalBanned     int      `json:"totalBanned"`
	BannedIPs       []string `json:"bannedIPs"`
}

func parseFail2banJailList(out string) []string {
	jails := []string{}
	for _, ln := range strings.Split(out, "\n") {
		if idx := strings.Index(ln, "Jail list:"); idx != -1 {
			raw := strings.TrimSpace(ln[idx+len("Jail list:"):])
			for _, j := range strings.Split(raw, ",") {
				j = strings.TrimSpace(j)
				if validJailNameRe.MatchString(j) {
					jails = append(jails, j)
				}
			}
		}
	}
	return jails
}

func parseFail2banJailStatus(name, out string) fail2banJailStatus {
	st := fail2banJailStatus{Name: name, BannedIPs: []string{}}
	for _, ln := range strings.Split(out, "\n") {
		t := strings.TrimSpace(ln)
		switch {
		case strings.Contains(t, "Currently failed:"):
			st.CurrentlyFailed = parseLastInt(t)
		case strings.Contains(t, "Total failed:"):
			st.TotalFailed = parseLastInt(t)
		case strings.Contains(t, "Currently banned:"):
			st.CurrentlyBanned = parseLastInt(t)
		case strings.Contains(t, "Total banned:"):
			st.TotalBanned = parseLastInt(t)
		case strings.Contains(t, "Banned IP list:"):
			if idx := strings.Index(t, "Banned IP list:"); idx != -1 {
				raw := strings.TrimSpace(t[idx+len("Banned IP list:"):])
				for _, ip := range strings.Fields(raw) {
					if ip != "" {
						st.BannedIPs = append(st.BannedIPs, ip)
					}
				}
			}
		}
	}
	return st
}

func parseLastInt(s string) int {
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return 0
	}
	v, _ := strconv.Atoi(fields[len(fields)-1])
	return v
}

func handleFail2banStatus(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false, "jails": []fail2banJailStatus{}})
		return
	}
	if _, err := exec.LookPath("fail2ban-client"); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false, "jails": []fail2banJailStatus{}})
		return
	}
	out, err := runPrivileged(4*time.Second, "fail2ban-client", "status")
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed": true,
			"active":    false,
			"jails":     []fail2banJailStatus{},
			"error":     strings.TrimSpace(out),
		})
		return
	}
	jailNames := parseFail2banJailList(out)
	jails := make([]fail2banJailStatus, 0, len(jailNames))
	for _, jn := range jailNames {
		jOut, jErr := runPrivileged(4*time.Second, "fail2ban-client", "status", jn)
		if jErr == nil {
			jails = append(jails, parseFail2banJailStatus(jn, jOut))
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"installed": true,
		"active":    true,
		"jails":     jails,
	})
}

func handleFail2banBanAction(w http.ResponseWriter, r *http.Request, ban bool) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Jail string `json:"jail"`
		IP   string `json:"ip"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 8*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	jail := strings.TrimSpace(req.Jail)
	ip := strings.TrimSpace(req.IP)
	if !validJailNameRe.MatchString(jail) {
		writeErr(w, http.StatusBadRequest, "invalid jail name")
		return
	}
	if net.ParseIP(ip) == nil {
		writeErr(w, http.StatusBadRequest, "invalid IP address")
		return
	}
	sub := "unbanip"
	auditAct := "fail2ban_unban"
	if ban {
		sub = "banip"
		auditAct = "fail2ban_ban"
	}
	out, err := runPrivileged(5*time.Second, "fail2ban-client", "set", jail, sub, ip)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	logAudit(r, auditAct, jail, "ip="+ip)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": strings.TrimSpace(out)})
}

func handleFail2banUnban(w http.ResponseWriter, r *http.Request) {
	handleFail2banBanAction(w, r, false)
}

func handleFail2banBan(w http.ResponseWriter, r *http.Request) {
	handleFail2banBanAction(w, r, true)
}

func handleFail2banLogs(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	logPath := "/var/log/fail2ban.log"
	if _, err := os.Stat(logPath); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"lines": []string{"(/var/log/fail2ban.log bulunamadı)"}})
		return
	}
	out, err := runPrivileged(3*time.Second, "tail", "-n", "120", logPath)
	if err != nil && strings.TrimSpace(out) == "" {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	writeJSON(w, http.StatusOK, map[string]any{"lines": lines})
}
