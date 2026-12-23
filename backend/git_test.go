package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestGitParsersAndSlug(t *testing.T) {
	if s := extractGitHubSlug("git@github.com:hsnacar/wasm-os.git"); s != "hsnacar/wasm-os" {
		t.Fatalf("unexpected slug: %q", s)
	}
	if s := extractGitHubSlug("https://token@github.com/hsnacar/wasm-os.git"); s != "hsnacar/wasm-os" {
		t.Fatalf("unexpected https slug: %q", s)
	}
	if m := maskGitRemoteURL("https://ghp_secret@github.com/a/b.git"); m != "https://***@github.com/a/b.git" {
		t.Fatalf("unexpected masked URL: %q", m)
	}

	changes := parseGitPorcelain(" M backend/main.go\n?? web/git.js\n")
	if len(changes) != 2 || changes[0].Code != "M" || changes[0].Path != "backend/main.go" || changes[1].Code != "??" {
		t.Fatalf("unexpected porcelain parse: %+v", changes)
	}

	commits := parseGitLog("abc1234|Hasan|2 hours ago|Initial commit\n")
	if len(commits) != 1 || commits[0].Hash != "abc1234" || commits[0].Author != "Hasan" {
		t.Fatalf("unexpected log parse: %+v", commits)
	}
}

func TestGitHandlersEndToEnd(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	oldWS := workspaceRoot
	workspaceRoot = t.TempDir()
	defer func() { workspaceRoot = oldWS }()

	baseRoot, err := safePathForReq(httptest.NewRequest(http.MethodGet, "/", nil), "")
	if err != nil {
		t.Fatal(err)
	}
	repoDir, err := os.MkdirTemp(baseRoot, ".wasmos-git-test-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(repoDir)
	relName := filepath.Base(repoDir)
	for _, args := range [][]string{
		{"-C", repoDir, "init"},
		{"-C", repoDir, "config", "user.email", "test@example.com"},
		{"-C", repoDir, "config", "user.name", "Test User"},
	} {
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v (%s)", args, err, string(out))
		}
	}
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello\n"), 0644); err != nil {
		t.Fatal(err)
	}

	// Commit via handleGitAction
	body, _ := json.Marshal(map[string]any{"action": "commit", "path": relName, "message": "init readme"})
	req := httptest.NewRequest(http.MethodPost, "/api/git/action", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handleGitAction(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("git commit failed (%d): %s", w.Code, w.Body.String())
	}

	// Modify file & check status + diff
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello world\n"), 0644); err != nil {
		t.Fatal(err)
	}
	sReq := httptest.NewRequest(http.MethodGet, "/api/git/status?path="+relName, nil)
	sw := httptest.NewRecorder()
	handleGitStatus(sw, sReq)
	if sw.Code != http.StatusOK {
		t.Fatalf("git status failed: %d", sw.Code)
	}
	var st struct {
		IsRepo  bool        `json:"isRepo"`
		Changes []gitChange `json:"changes"`
		Commits []gitCommit `json:"commits"`
	}
	if err := json.Unmarshal(sw.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if !st.IsRepo || len(st.Changes) != 1 || st.Changes[0].Path != "README.md" || len(st.Commits) != 1 {
		t.Fatalf("unexpected git status: %+v", st)
	}

	dReq := httptest.NewRequest(http.MethodGet, "/api/git/diff?path="+relName+"&file=README.md", nil)
	dw := httptest.NewRecorder()
	handleGitDiff(dw, dReq)
	if dw.Code != http.StatusOK || !bytes.Contains(dw.Body.Bytes(), []byte("+hello world")) {
		t.Fatalf("unexpected git diff (%d): %s", dw.Code, dw.Body.String())
	}

	// Also verify absolute repoRoot path does NOT double-prefix baseRoot
	absReq := httptest.NewRequest(http.MethodGet, "/api/git/diff?path="+repoDir+"&file=README.md", nil)
	aw := httptest.NewRecorder()
	handleGitDiff(aw, absReq)
	if aw.Code != http.StatusOK || !bytes.Contains(aw.Body.Bytes(), []byte("+hello world")) {
		t.Fatalf("unexpected git diff with absolute path (%d): %s", aw.Code, aw.Body.String())
	}
}
