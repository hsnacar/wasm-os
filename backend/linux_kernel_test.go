package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestChmodValidation(t *testing.T) {
	oldWS := workspaceRoot
	workspaceRoot = t.TempDir()
	defer func() { workspaceRoot = oldWS }()

	reqRoot := httptest.NewRequest(http.MethodGet, "/", nil)
	rootDir, err := safePathForReq(reqRoot, "")
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.CreateTemp(rootDir, "wasmos_chmod_test_*")
	if err != nil {
		t.Fatal(err)
	}
	fPath := f.Name()
	_ = f.Close()
	defer os.Remove(fPath)
	rel := "/" + filepath.Base(fPath)

	// Valid chmod
	testDB := filepath.Join(t.TempDir(), "test.db")
	req := httptest.NewRequest(http.MethodPost, "/api/chmod", bytes.NewBufferString(`{"path":"`+rel+`","mode":"0755","recursive":false}`))
	req.Header.Set("X-Wasmos-DB", testDB)
	w := httptest.NewRecorder()
	handleChmod(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	st, err := os.Stat(fPath)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0755 {
		t.Fatalf("expected mode 0755, got %04o", st.Mode().Perm())
	}

	// Invalid octal mode
	reqBad := httptest.NewRequest(http.MethodPost, "/api/chmod", bytes.NewBufferString(`{"path":"`+rel+`","mode":"9999"}`))
	wBad := httptest.NewRecorder()
	handleChmod(wBad, reqBad)
	if wBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid mode, got %d", wBad.Code)
	}
}

func TestSafePathForReqTraversalBlocked(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/list?path=/../../etc/passwd", nil)
	rootDir := resolveUserRoot(req)
	p, err := safePathForReq(req, "/../../etc/passwd")
	if err != nil {
		return // traversal rejected
	}
	absRoot, _ := filepath.Abs(rootDir)
	if !filepath.HasPrefix(p, absRoot) {
		t.Fatalf("path escaped user root: %s not in %s", p, absRoot)
	}
}

func TestRestrictedUserPrivilegedEndpointsForbidden(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("skipping non-root restriction test when running as root")
	}
	// When running as non-root without passwordless sudo, privileged endpoints must return 403
	if isProcessSuperUser() {
		t.Skip("process has passwordless sudo; skipping restricted-user 403 test")
	}

	cases := []struct {
		name    string
		method  string
		path    string
		body    string
		handler http.HandlerFunc
	}{
		{"chown", http.MethodPost, "/api/fs/chown", `{"path":"/","owner":"root"}`, handleChown},
		{"groups_create", http.MethodPost, "/api/groups/create", `{"name":"testgrp"}`, handleGroupsCreate},
		{"groups_member", http.MethodPost, "/api/groups/member", `{"group":"testgrp","username":"u","action":"add"}`, handleGroupsMember},
		{"groups_delete", http.MethodPost, "/api/groups/delete", `{"name":"testgrp"}`, handleGroupsDelete},
		{"user_limits", http.MethodPost, "/api/users/limits", `{"username":"u","diskMB":100}`, handleUserLimits},
		{"system_auth_logs", http.MethodGet, "/api/logs/system-auth", "", handleSystemAuthLogs},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
			w := httptest.NewRecorder()
			tc.handler(w, req)
			if w.Code != http.StatusForbidden {
				t.Fatalf("%s: expected 403 Forbidden, got %d (%s)", tc.name, w.Code, w.Body.String())
			}
		})
	}
}

func TestMatchAllowedHostPattern(t *testing.T) {
	if !matchAllowedHostPattern("google.com", "*.google.com") {
		t.Fatal("expected *.google.com to match apex google.com")
	}
	if !matchAllowedHostPattern("mail.google.com", "*.google.com/*") {
		t.Fatal("expected *.google.com/* to match mail.google.com")
	}
	if !matchAllowedHostPattern("docs.google.com", "https://*.google.com/document/d/1") {
		t.Fatal("expected URL wildcard pattern to match docs.google.com")
	}
	if matchAllowedHostPattern("evilgoogle.com", "*.google.com") {
		t.Fatal("expected *.google.com NOT to match evilgoogle.com")
	}
	if !matchAllowedHostPattern("anything.example.org", "*") {
		t.Fatal("expected * to match any host")
	}
}

func TestCheckDangerousCommand(t *testing.T) {
	blockedCases := []string{
		"rm -rf /",
		"rm -rf /*",
		"rm -rf /etc",
		"rm -rf /home/*",
		"rm -rf --no-preserve-root /tmp/x",
		"mkfs.ext4 /dev/sda1",
		"dd if=/dev/zero of=/dev/sda bs=1M",
		":(){ :|:& };:",
		"chmod -R 777 /",
		"shutdown -h now",
		`"rm" -rf /`,
		`\rm -rf /`,
		`/bin/rm -r -f /etc`,
		`command rm -rf /var`,
		`find / -delete`,
		`> /dev/sda`,
		`chmod 000 /etc`,
	}
	for _, cmd := range blockedCases {
		if blk, _ := checkDangerousCommand(cmd); !blk {
			t.Fatalf("expected dangerous command to be blocked: %q", cmd)
		}
	}
	allowedCases := []string{
		"ls -la",
		"rm -rf /tmp/ui_qa_dir",
		"rm -f /home/dev1/test.txt",
		"chmod -R 755 /srv/groups/ekip",
		"cat /etc/os-release",
	}
	for _, cmd := range allowedCases {
		if blk, reason := checkDangerousCommand(cmd); blk {
			t.Fatalf("expected safe command NOT to be blocked: %q (reason=%s)", cmd, reason)
		}
	}
}

func TestTermAllowlistMatching(t *testing.T) {
	allowlist := []string{"reboot", "rm -rf /var/cache/"}
	if !isCommandInAllowlist("reboot", allowlist) {
		t.Fatal("expected exact command 'reboot' to match allowlist")
	}
	if !isCommandInAllowlist("rm -rf /var/cache/apt", allowlist) {
		t.Fatal("expected prefix 'rm -rf /var/cache/apt' to match allowlist")
	}
	if isCommandInAllowlist("rm -rf /etc", allowlist) {
		t.Fatal("expected 'rm -rf /etc' NOT to match allowlist")
	}
}
