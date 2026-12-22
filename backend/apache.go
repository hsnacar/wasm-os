package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

func runApacheConfigTest() (string, error) {
	if _, err := exec.LookPath("apache2ctl"); err == nil {
		return runPrivileged(5*time.Second, "apache2ctl", "configtest")
	}
	if _, err := exec.LookPath("httpd"); err == nil {
		return runPrivileged(5*time.Second, "httpd", "-t")
	}
	return "apache2ctl/httpd not found", fmt.Errorf("apache binary not found")
}

func findApacheBin() string {
	for _, name := range []string{"apache2ctl", "apache2", "httpd"} {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	for _, p := range []string{"/usr/sbin/apache2ctl", "/usr/sbin/apache2", "/usr/sbin/httpd"} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func isAllowedApacheConfigPath(p string) bool {
	clean := filepath.Clean(p)
	return strings.HasPrefix(clean, "/etc/apache2/") || strings.HasPrefix(clean, "/etc/httpd/")
}

func listApacheSites() []map[string]any {
	sites := []map[string]any{}
	seen := map[string]bool{}
	enabledNames := map[string]bool{}
	if entries, err := os.ReadDir("/etc/apache2/sites-enabled"); err == nil {
		for _, e := range entries {
			enabledNames[e.Name()] = true
		}
	}
	dirs := []string{"/etc/apache2/sites-available", "/etc/apache2/sites-enabled", "/etc/httpd/conf.d"}
	for _, d := range dirs {
		entries, err := os.ReadDir(d)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(e.Name(), ".conf") {
				continue
			}
			full := filepath.Join(d, e.Name())
			if seen[full] {
				continue
			}
			seen[full] = true
			enabled := strings.Contains(d, "sites-enabled") || strings.Contains(d, "conf.d") || enabledNames[e.Name()]
			sites = append(sites, map[string]any{
				"name":    e.Name(),
				"path":    full,
				"enabled": enabled,
			})
		}
	}
	sort.Slice(sites, func(i, j int) bool {
		return sites[i]["name"].(string) < sites[j]["name"].(string)
	})
	return sites
}

func parseApacheRoutes(sites []map[string]any) []map[string]any {
	reVHost := regexp.MustCompile(`(?i)<VirtualHost\s+([^>]+)>`)
	reServerName := regexp.MustCompile(`(?i)^\s*ServerName\s+(\S+)`)
	reServerAlias := regexp.MustCompile(`(?i)^\s*ServerAlias\s+(.+)$`)
	reDocRoot := regexp.MustCompile(`(?i)^\s*DocumentRoot\s+["']?([^"'\s#]+)["']?`)
	reProxyPass := regexp.MustCompile(`(?i)^\s*ProxyPass(?:Match)?\s+\S+\s+(https?://\S+|fcgi://\S+|ws://\S+)`)

	routes := []map[string]any{}
	for _, s := range sites {
		if enabled, _ := s["enabled"].(bool); !enabled {
			continue
		}
		p := s["path"].(string)
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		domainSet := map[string]bool{}
		listenSet := map[string]bool{}
		upstreamSet := map[string]bool{}
		rootSet := map[string]bool{}

		for _, line := range strings.Split(string(raw), "\n") {
			trim := strings.TrimSpace(line)
			if trim == "" || strings.HasPrefix(trim, "#") {
				continue
			}
			if m := reVHost.FindStringSubmatch(trim); len(m) == 2 {
				listenSet[strings.TrimSpace(m[1])] = true
			}
			if m := reServerName.FindStringSubmatch(trim); len(m) == 2 {
				domainSet[m[1]] = true
			}
			if m := reServerAlias.FindStringSubmatch(trim); len(m) == 2 {
				for _, a := range strings.Fields(m[1]) {
					domainSet[a] = true
				}
			}
			if m := reDocRoot.FindStringSubmatch(trim); len(m) == 2 {
				rootSet[m[1]] = true
			}
			if m := reProxyPass.FindStringSubmatch(trim); len(m) == 2 {
				upstreamSet[m[1]] = true
			}
		}

		toSlice := func(m map[string]bool) []string {
			out := make([]string, 0, len(m))
			for k := range m {
				out = append(out, k)
			}
			sort.Strings(out)
			return out
		}
		routes = append(routes, map[string]any{
			"site":      s["name"],
			"path":      p,
			"domains":   toSlice(domainSet),
			"listens":   toSlice(listenSet),
			"upstreams": toSlice(upstreamSet),
			"roots":     toSlice(rootSet),
		})
	}
	return routes
}

func handleApacheStatus(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false})
		return
	}
	bin := findApacheBin()
	if bin == "" {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false})
		return
	}
	active := false
	if out, err := runCmdOut(2*time.Second, "pgrep", "-x", "apache2"); err == nil && out != "" {
		active = true
	} else if out, err := runCmdOut(2*time.Second, "pgrep", "-x", "httpd"); err == nil && out != "" {
		active = true
	}
	sites := listApacheSites()
	routes := parseApacheRoutes(sites)
	writeJSON(w, http.StatusOK, map[string]any{
		"installed": true,
		"active":    active,
		"bin":       bin,
		"sites":     sites,
		"routes":    routes,
	})
}

func handleApacheSite(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	switch r.Method {
	case http.MethodGet:
		p := strings.TrimSpace(r.URL.Query().Get("path"))
		if !isAllowedApacheConfigPath(p) {
			writeErr(w, http.StatusForbidden, "invalid apache config path")
			return
		}
		data, err := os.ReadFile(p)
		if err != nil {
			writeErr(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"path": p, "content": string(data)})

	case http.MethodPost:
		var req struct {
			Path    string `json:"path"`
			Content string `json:"content"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		if !isAllowedApacheConfigPath(req.Path) {
			writeErr(w, http.StatusForbidden, "invalid apache config path")
			return
		}
		prev, _ := os.ReadFile(req.Path)
		if err := os.WriteFile(req.Path, []byte(req.Content), 0644); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		if out, err := runApacheConfigTest(); err != nil {
			_ = os.WriteFile(req.Path, prev, 0644)
			writeErr(w, http.StatusBadRequest, "apache configtest failed (reverted): "+out)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Syntax OK"})

	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
	}
}

func handleApacheReload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	if out, err := runApacheConfigTest(); err != nil {
		writeErr(w, http.StatusBadRequest, "configtest failed: "+out)
		return
	}
	svc := "apache2"
	if _, err := exec.LookPath("apache2ctl"); err != nil {
		svc = "httpd"
	}
	if out, err := runPrivileged(5*time.Second, "systemctl", "reload", svc); err != nil {
		gracefulCmd := "apache2ctl"
		gracefulArg := "graceful"
		if svc == "httpd" {
			gracefulCmd = "httpd"
			gracefulArg = "-k"
		}
		var out2 string
		var err2 error
		if svc == "httpd" {
			out2, err2 = runPrivileged(5*time.Second, gracefulCmd, gracefulArg, "graceful")
		} else {
			out2, err2 = runPrivileged(5*time.Second, gracefulCmd, gracefulArg)
		}
		if err2 != nil {
			writeErr(w, http.StatusBadRequest, out+" / "+out2)
			return
		}
	}
	logAudit(r, "apache_reload", "apache2", "reloaded")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Apache2 reloaded"})
}

func handleApacheLogs(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	kind := r.URL.Query().Get("kind")
	if kind == "" {
		kind = "error"
	}
	candidates := []string{"/var/log/apache2/error.log", "/var/log/httpd/error_log"}
	if kind == "access" {
		candidates = []string{"/var/log/apache2/access.log", "/var/log/httpd/access_log"}
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			out, _ := runPrivileged(3*time.Second, "tail", "-n", "120", p)
			writeJSON(w, http.StatusOK, map[string]any{"source": p, "lines": strings.Split(out, "\n")})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"source": "none", "lines": []string{"Apache log file not found."}})
}
