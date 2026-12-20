package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var cronMacroRe = regexp.MustCompile(`^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)$`)
var cronFieldRe = regexp.MustCompile(`^[0-9*,/\-a-zA-Z]+$`)

const wasmosDisabledPrefix = "# [WASMOS_DISABLED] "

type cronJob struct {
	LineIndex int    `json:"lineIndex"`
	Schedule  string `json:"schedule"`
	Command   string `json:"command"`
	Comment   string `json:"comment,omitempty"`
	Enabled   bool   `json:"enabled"`
}

type cronSystemJob struct {
	File string `json:"file"`
	Line string `json:"line"`
}

func validateCronSchedule(sched string) bool {
	s := strings.TrimSpace(sched)
	if s == "" {
		return false
	}
	if cronMacroRe.MatchString(strings.ToLower(s)) {
		return true
	}
	fields := strings.Fields(s)
	if len(fields) != 5 {
		return false
	}
	for _, f := range fields {
		if !cronFieldRe.MatchString(f) {
			return false
		}
	}
	return true
}

func parseCronJobLine(idx int, line string) (cronJob, bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return cronJob{}, false
	}
	enabled := true
	if strings.HasPrefix(trimmed, wasmosDisabledPrefix) {
		enabled = false
		trimmed = strings.TrimSpace(strings.TrimPrefix(trimmed, wasmosDisabledPrefix))
	} else if strings.HasPrefix(trimmed, "#") {
		return cronJob{}, false
	}

	// Skip env assignments like PATH=... or MAILTO=...
	if eq := strings.Index(trimmed, "="); eq > 0 && !strings.ContainsAny(trimmed[:eq], " \t") && !strings.HasPrefix(trimmed, "@") {
		return cronJob{}, false
	}

	var sched, rest string
	if strings.HasPrefix(trimmed, "@") {
		parts := strings.Fields(trimmed)
		if len(parts) < 2 || !validateCronSchedule(parts[0]) {
			return cronJob{}, false
		}
		sched = parts[0]
		rest = strings.TrimSpace(strings.TrimPrefix(trimmed, parts[0]))
	} else {
		fields := strings.Fields(trimmed)
		if len(fields) < 6 {
			return cronJob{}, false
		}
		sched = strings.Join(fields[:5], " ")
		if !validateCronSchedule(sched) {
			return cronJob{}, false
		}
		// Extract command keeping original spacing after 5th field
		pos := 0
		for i := 0; i < 5; i++ {
			for pos < len(trimmed) && (trimmed[pos] == ' ' || trimmed[pos] == '\t') {
				pos++
			}
			pos += len(fields[i])
		}
		rest = strings.TrimSpace(trimmed[pos:])
	}

	comment := ""
	cmd := rest
	if cIdx := strings.Index(rest, " # "); cIdx != -1 {
		cmd = strings.TrimSpace(rest[:cIdx])
		comment = strings.TrimSpace(rest[cIdx+3:])
	}
	if cmd == "" {
		return cronJob{}, false
	}
	return cronJob{
		LineIndex: idx,
		Schedule:  sched,
		Command:   cmd,
		Comment:   comment,
		Enabled:   enabled,
	}, true
}

func parseCrontabLines(raw string) ([]string, []cronJob) {
	if strings.TrimSpace(raw) == "" {
		return []string{}, []cronJob{}
	}
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	// Drop single trailing empty line from split
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	jobs := make([]cronJob, 0)
	for i, ln := range lines {
		if job, ok := parseCronJobLine(i, ln); ok {
			jobs = append(jobs, job)
		}
	}
	return lines, jobs
}

func formatCronLine(schedule, command, comment string, enabled bool) string {
	line := strings.TrimSpace(schedule) + " " + strings.TrimSpace(command)
	if c := strings.TrimSpace(comment); c != "" {
		line += " # " + strings.ReplaceAll(c, "\n", " ")
	}
	if !enabled {
		return wasmosDisabledPrefix + line
	}
	return line
}

func readUserCrontab(username string) (string, error) {
	var args []string
	if username != "" && username != currentProcessUser() {
		args = []string{"-u", username, "-l"}
	} else {
		args = []string{"-l"}
	}
	out, err := runPrivileged(5*time.Second, "crontab", args...)
	if err != nil {
		low := strings.ToLower(out)
		if strings.Contains(low, "no crontab") {
			return "", nil
		}
		return "", fmt.Errorf("%s", strings.TrimSpace(out))
	}
	return out, nil
}

func writeUserCrontab(username, content string) error {
	if !strings.HasSuffix(content, "\n") && content != "" {
		content += "\n"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	var cmd *exec.Cmd
	if username != "" && username != currentProcessUser() {
		if os.Geteuid() == 0 {
			cmd = exec.CommandContext(ctx, "crontab", "-u", username, "-")
		} else {
			cmd = exec.CommandContext(ctx, "sudo", "-n", "crontab", "-u", username, "-")
		}
	} else {
		cmd = exec.CommandContext(ctx, "crontab", "-")
	}
	cmd.Stdin = strings.NewReader(content)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s (%v)", strings.TrimSpace(string(out)), err)
	}
	return nil
}

func readSystemCronD() []cronSystemJob {
	out := []cronSystemJob{}
	entries, err := os.ReadDir("/etc/cron.d")
	if err != nil {
		return out
	}
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		raw, rerr := os.ReadFile(filepath.Join("/etc/cron.d", e.Name()))
		if rerr != nil {
			continue
		}
		for _, ln := range strings.Split(string(raw), "\n") {
			t := strings.TrimSpace(ln)
			if t == "" || strings.HasPrefix(t, "#") {
				continue
			}
			out = append(out, cronSystemJob{File: e.Name(), Line: t})
		}
	}
	return out
}

func handleCronList(w http.ResponseWriter, r *http.Request) {
	eff := resolveEffectiveUser(r)
	isSuper := isEffectiveSuperUser(r)
	raw, err := readUserCrontab(eff)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"user":       eff,
			"jobs":       []cronJob{},
			"systemJobs": []cronSystemJob{},
			"warning":    err.Error(),
		})
		return
	}
	_, jobs := parseCrontabLines(raw)
	sysJobs := []cronSystemJob{}
	if isSuper {
		sysJobs = readSystemCronD()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":       eff,
		"jobs":       jobs,
		"systemJobs": sysJobs,
	})
}

func handleCronSave(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		LineIndex *int   `json:"lineIndex"`
		Schedule  string `json:"schedule"`
		Command   string `json:"command"`
		Comment   string `json:"comment"`
		Enabled   *bool  `json:"enabled"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	sched := strings.TrimSpace(req.Schedule)
	if !validateCronSchedule(sched) {
		writeErr(w, http.StatusBadRequest, "Geçersiz cron zamanlama formatı (5 alan veya @daily/@hourly/@reboot)")
		return
	}
	cmdStr := strings.TrimSpace(req.Command)
	if cmdStr == "" || strings.ContainsAny(cmdStr, "\r\n") {
		writeErr(w, http.StatusBadRequest, "Geçersiz komut")
		return
	}
	if blocked, reason := checkDangerousCommandForReq(r, cmdStr); blocked {
		logAudit(r, "term_blocked", "cron", reason+": "+cmdStr)
		writeErr(w, http.StatusForbidden, "[WasmOS Güvenlik Engeli] "+reason)
		return
	}

	eff := resolveEffectiveUser(r)
	raw, err := readUserCrontab(eff)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "crontab okunamadı: "+err.Error())
		return
	}
	lines, _ := parseCrontabLines(raw)
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	formatted := formatCronLine(sched, cmdStr, req.Comment, enabled)
	if req.LineIndex != nil && *req.LineIndex >= 0 && *req.LineIndex < len(lines) {
		lines[*req.LineIndex] = formatted
	} else {
		lines = append(lines, formatted)
	}
	if err := writeUserCrontab(eff, strings.Join(lines, "\n")); err != nil {
		writeErr(w, http.StatusInternalServerError, "crontab yazılamadı: "+err.Error())
		return
	}
	logAudit(r, "cron_save", eff, sched+" "+cmdStr)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleCronToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		LineIndex int  `json:"lineIndex"`
		Enabled   bool `json:"enabled"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 8*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	eff := resolveEffectiveUser(r)
	raw, err := readUserCrontab(eff)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	lines, _ := parseCrontabLines(raw)
	if req.LineIndex < 0 || req.LineIndex >= len(lines) {
		writeErr(w, http.StatusBadRequest, "invalid lineIndex")
		return
	}
	job, ok := parseCronJobLine(req.LineIndex, lines[req.LineIndex])
	if !ok {
		writeErr(w, http.StatusBadRequest, "target line is not a cron job")
		return
	}
	lines[req.LineIndex] = formatCronLine(job.Schedule, job.Command, job.Comment, req.Enabled)
	if err := writeUserCrontab(eff, strings.Join(lines, "\n")); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	logAudit(r, "cron_toggle", eff, fmt.Sprintf("line=%d,enabled=%v", req.LineIndex, req.Enabled))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleCronDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		LineIndex int `json:"lineIndex"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 8*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	eff := resolveEffectiveUser(r)
	raw, err := readUserCrontab(eff)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	lines, _ := parseCrontabLines(raw)
	if req.LineIndex < 0 || req.LineIndex >= len(lines) {
		writeErr(w, http.StatusBadRequest, "invalid lineIndex")
		return
	}
	removed := lines[req.LineIndex]
	next := append(lines[:req.LineIndex], lines[req.LineIndex+1:]...)
	if err := writeUserCrontab(eff, strings.Join(next, "\n")); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	logAudit(r, "cron_delete", eff, removed)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleCronRun(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Command string `json:"command"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 16*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	cmdStr := strings.TrimSpace(req.Command)
	if cmdStr == "" {
		writeErr(w, http.StatusBadRequest, "command required")
		return
	}
	if blocked, reason := checkDangerousCommandForReq(r, cmdStr); blocked {
		logAudit(r, "term_blocked", "cron_run", reason+": "+cmdStr)
		writeErr(w, http.StatusForbidden, "[WasmOS Güvenlik Engeli] "+reason)
		return
	}
	stdout, stderr, code, _ := execInWorkspace(r, "", cmdStr)
	logAudit(r, "cron_run", resolveEffectiveUser(r), cmdStr)
	writeJSON(w, http.StatusOK, map[string]any{
		"stdout":   stdout,
		"stderr":   stderr,
		"exitCode": code,
	})
}
