package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

var (
	validJailNameRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
	validF2bDurRe   = regexp.MustCompile(`^[0-9]{1,6}[smhdw]?$`)
)

type fail2banConfig struct {
	Bantime      string `json:"bantime"`
	Findtime     string `json:"findtime"`
	Maxretry     int    `json:"maxretry"`
	IgnoreIP     string `json:"ignoreip"`
	SSHDEnabled  bool   `json:"sshdEnabled"`
	NginxEnabled bool   `json:"nginxEnabled"`
}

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

func defaultFail2banConfig() fail2banConfig {
	return fail2banConfig{
		Bantime:     "1h",
		Findtime:    "10m",
		Maxretry:    5,
		IgnoreIP:    "127.0.0.1/8 ::1",
		SSHDEnabled: true,
	}
}

func validateFail2banConfig(cfg *fail2banConfig) error {
	cfg.Bantime = strings.TrimSpace(cfg.Bantime)
	cfg.Findtime = strings.TrimSpace(cfg.Findtime)
	cfg.IgnoreIP = strings.Join(strings.Fields(cfg.IgnoreIP), " ")
	if cfg.Bantime == "" {
		cfg.Bantime = "1h"
	}
	if cfg.Findtime == "" {
		cfg.Findtime = "10m"
	}
	if !validF2bDurRe.MatchString(cfg.Bantime) {
		return fmt.Errorf("invalid bantime (e.g. 10m, 1h, 24h, 3600)")
	}
	if !validF2bDurRe.MatchString(cfg.Findtime) {
		return fmt.Errorf("invalid findtime (e.g. 10m, 1h, 600)")
	}
	if cfg.Maxretry < 1 || cfg.Maxretry > 100 {
		return fmt.Errorf("maxretry must be between 1 and 100")
	}
	if cfg.IgnoreIP != "" {
		for _, tok := range strings.Fields(cfg.IgnoreIP) {
			if net.ParseIP(tok) == nil {
				if _, _, err := net.ParseCIDR(tok); err != nil {
					return fmt.Errorf("invalid ignoreip entry: %s", tok)
				}
			}
		}
	}
	return nil
}

func parseJailLocal(content string) fail2banConfig {
	cfg := defaultFail2banConfig()
	section := ""
	for _, raw := range strings.Split(content, "\n") {
		ln := strings.TrimSpace(raw)
		if ln == "" || strings.HasPrefix(ln, "#") || strings.HasPrefix(ln, ";") {
			continue
		}
		if strings.HasPrefix(ln, "[") && strings.HasSuffix(ln, "]") {
			section = strings.ToLower(strings.TrimSpace(ln[1 : len(ln)-1]))
			continue
		}
		parts := strings.SplitN(ln, "=", 2)
		if len(parts) != 2 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(parts[0]))
		v := strings.TrimSpace(parts[1])
		switch section {
		case "default":
			switch k {
			case "bantime":
				cfg.Bantime = v
			case "findtime":
				cfg.Findtime = v
			case "maxretry":
				if n, err := strconv.Atoi(v); err == nil && n > 0 {
					cfg.Maxretry = n
				}
			case "ignoreip":
				cfg.IgnoreIP = v
			}
		case "sshd":
			if k == "enabled" {
				cfg.SSHDEnabled = strings.EqualFold(v, "true") || v == "1"
			}
		case "nginx-http-auth":
			if k == "enabled" {
				cfg.NginxEnabled = strings.EqualFold(v, "true") || v == "1"
			}
		}
	}
	return cfg
}

func buildJailLocal(cfg fail2banConfig) string {
	var b strings.Builder
	b.WriteString("# Managed by WasmOS\n[DEFAULT]\n")
	b.WriteString("bantime = " + cfg.Bantime + "\n")
	b.WriteString("findtime = " + cfg.Findtime + "\n")
	b.WriteString(fmt.Sprintf("maxretry = %d\n", cfg.Maxretry))
	if cfg.IgnoreIP != "" {
		b.WriteString("ignoreip = " + cfg.IgnoreIP + "\n")
	}
	b.WriteString("\n[sshd]\n")
	b.WriteString(fmt.Sprintf("enabled = %t\n", cfg.SSHDEnabled))
	if cfg.NginxEnabled {
		b.WriteString("\n[nginx-http-auth]\n")
		b.WriteString("enabled = true\n")
	}
	return b.String()
}

func readJailLocalConfig() fail2banConfig {
	data, err := os.ReadFile("/etc/fail2ban/jail.local")
	if err != nil {
		return defaultFail2banConfig()
	}
	return parseJailLocal(string(data))
}

func writeJailLocalAndReload(cfg fail2banConfig) error {
	content := buildJailLocal(cfg)
	b64 := base64.StdEncoding.EncodeToString([]byte(content))
	cmd := fmt.Sprintf("mkdir -p /etc/fail2ban && echo %q | base64 -d > /etc/fail2ban/jail.local", b64)
	if out, err := runPrivileged(5*time.Second, "sh", "-c", cmd); err != nil {
		return fmt.Errorf("%s (%v)", strings.TrimSpace(out), err)
	}
	if _, err := runPrivileged(6*time.Second, "fail2ban-client", "reload"); err != nil {
		_, _ = runPrivileged(6*time.Second, "systemctl", "restart", "fail2ban")
	}
	return nil
}

func isNginxPresent() bool {
	_, err := exec.LookPath("nginx")
	return err == nil
}

func handleFail2banStatus(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed":  false,
			"canInstall": false,
			"jails":      []fail2banJailStatus{},
		})
		return
	}
	canInstall := runtime.GOOS == "linux"
	if _, err := exec.LookPath("fail2ban-client"); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed":      false,
			"canInstall":     canInstall,
			"nginxInstalled": isNginxPresent(),
			"config":         readJailLocalConfig(),
			"jails":          []fail2banJailStatus{},
		})
		return
	}
	out, err := runPrivileged(4*time.Second, "fail2ban-client", "status")
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed":      true,
			"canInstall":     canInstall,
			"active":         false,
			"nginxInstalled": isNginxPresent(),
			"config":         readJailLocalConfig(),
			"jails":          []fail2banJailStatus{},
			"error":          strings.TrimSpace(out),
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
		"installed":      true,
		"canInstall":     canInstall,
		"active":         true,
		"nginxInstalled": isNginxPresent(),
		"config":         readJailLocalConfig(),
		"jails":          jails,
	})
}

func handleFail2banInstall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	cfg := defaultFail2banConfig()
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(nil, r.Body, 8*1024)).Decode(&cfg)
	}
	if err := validateFail2banConfig(&cfg); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	var installCmd string
	switch {
	case func() bool { _, e := exec.LookPath("apt-get"); return e == nil }():
		installCmd = "DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fail2ban"
	case func() bool { _, e := exec.LookPath("dnf"); return e == nil }():
		installCmd = "dnf install -y -q fail2ban"
	case func() bool { _, e := exec.LookPath("yum"); return e == nil }():
		installCmd = "yum install -y -q fail2ban"
	case func() bool { _, e := exec.LookPath("pacman"); return e == nil }():
		installCmd = "pacman -Sy --noconfirm fail2ban"
	case func() bool { _, e := exec.LookPath("apk"); return e == nil }():
		installCmd = "apk add --no-cache fail2ban"
	default:
		writeErr(w, http.StatusBadRequest, "unsupported package manager (apt-get/dnf/yum/pacman/apk not found)")
		return
	}

	out, err := runPrivileged(90*time.Second, "sh", "-c", installCmd)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "install failed: "+strings.TrimSpace(out))
		return
	}

	if err := writeJailLocalAndReload(cfg); err != nil {
		writeErr(w, http.StatusInternalServerError, "config failed: "+err.Error())
		return
	}

	_, _ = runPrivileged(8*time.Second, "sh", "-c", "systemctl enable --now fail2ban 2>/dev/null || rc-service fail2ban start 2>/dev/null || true")
	logAudit(r, "fail2ban_install", "fail2ban", fmt.Sprintf("bantime=%s maxretry=%d", cfg.Bantime, cfg.Maxretry))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "config": cfg})
}

func handleFail2banConfig(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]any{
			"config":         readJailLocalConfig(),
			"nginxInstalled": isNginxPresent(),
		})
		return
	}
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
		return
	}
	cfg := defaultFail2banConfig()
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 8*1024)).Decode(&cfg); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if err := validateFail2banConfig(&cfg); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := writeJailLocalAndReload(cfg); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	logAudit(r, "fail2ban_config", "jail.local", fmt.Sprintf("bantime=%s maxretry=%d sshd=%t nginx=%t", cfg.Bantime, cfg.Maxretry, cfg.SSHDEnabled, cfg.NginxEnabled))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "config": cfg})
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
