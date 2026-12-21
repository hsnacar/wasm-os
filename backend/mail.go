package main

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var validQueueIDRe = regexp.MustCompile(`^[A-Za-z0-9]{5,24}$`)

type mailQueueEntry struct {
	QueueID   string `json:"queueId"`
	QueueName string `json:"queueName"`
	Sender    string `json:"sender"`
	Recipient string `json:"recipient"`
	Size      int64  `json:"size"`
	Reason    string `json:"reason"`
}

func isMailServerInstalled() bool {
	if _, err := exec.LookPath("postqueue"); err == nil {
		return true
	}
	if _, err := exec.LookPath("postfix"); err == nil {
		return true
	}
	if _, err := exec.LookPath("dovecot"); err == nil {
		return true
	}
	return false
}

func parsePostqueueJSON(out string) []mailQueueEntry {
	entries := []mailQueueEntry{}
	for _, ln := range strings.Split(out, "\n") {
		ln = strings.TrimSpace(ln)
		if ln == "" || !strings.HasPrefix(ln, "{") {
			continue
		}
		var raw struct {
			QueueName  string `json:"queue_name"`
			QueueID    string `json:"queue_id"`
			MessageSize int64 `json:"message_size"`
			Sender     string `json:"sender"`
			Recipients []struct {
				Address     string `json:"address"`
				DelayReason string `json:"delay_reason"`
			} `json:"recipients"`
		}
		if json.Unmarshal([]byte(ln), &raw) == nil && raw.QueueID != "" {
			rec := "-"
			reason := ""
			if len(raw.Recipients) > 0 {
				rec = raw.Recipients[0].Address
				reason = raw.Recipients[0].DelayReason
			}
			entries = append(entries, mailQueueEntry{
				QueueID:   raw.QueueID,
				QueueName: raw.QueueName,
				Sender:    raw.Sender,
				Recipient: rec,
				Size:      raw.MessageSize,
				Reason:    reason,
			})
		}
	}
	return entries
}

func handleMailStatus(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false, "queue": []mailQueueEntry{}})
		return
	}
	if !isMailServerInstalled() {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false, "queue": []mailQueueEntry{}})
		return
	}
	services := map[string]string{}
	for _, svc := range []string{"postfix", "dovecot", "opendkim", "rspamd"} {
		st := strings.TrimSpace(runReadOnlyCmd(2*time.Second, "systemctl", "is-active", svc))
		if st != "" && !strings.Contains(st, "not found") {
			services[svc] = st
		}
	}
	queue := []mailQueueEntry{}
	if _, err := exec.LookPath("postqueue"); err == nil {
		out, qerr := runPrivileged(4*time.Second, "postqueue", "-j")
		if qerr == nil {
			queue = parsePostqueueJSON(out)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"installed": true,
		"services":  services,
		"queue":     queue,
	})
}

func handleMailQueueAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Action  string `json:"action"` // flush | delete
		QueueID string `json:"queueId"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 8*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	switch req.Action {
	case "flush":
		out, err := runPrivileged(10*time.Second, "postqueue", "-f")
		if err != nil {
			writeErr(w, http.StatusInternalServerError, out)
			return
		}
		logAudit(r, "mail_queue_flush", "postfix", "")
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case "delete":
		qid := strings.TrimSpace(req.QueueID)
		if !validQueueIDRe.MatchString(qid) {
			writeErr(w, http.StatusBadRequest, "invalid queueId")
			return
		}
		out, err := runPrivileged(5*time.Second, "postsuper", "-d", qid)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, out)
			return
		}
		logAudit(r, "mail_queue_delete", qid, "")
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		writeErr(w, http.StatusBadRequest, "unsupported action (expected flush or delete)")
	}
}

func handleMailLogs(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	for _, p := range []string{"/var/log/mail.log", "/var/log/maillog"} {
		if _, err := os.Stat(p); err == nil {
			out, rerr := runPrivileged(3*time.Second, "tail", "-n", "120", p)
			if rerr == nil {
				writeJSON(w, http.StatusOK, map[string]any{"lines": strings.Split(strings.TrimSpace(out), "\n")})
				return
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"lines": []string{"(/var/log/mail.log bulunamadı)"}})
}
