package main

import (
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

var (
	validGitRefRe    = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,120}$`)
	validGitHubSlug  = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)
	validGitCloneURL = regexp.MustCompile(`^(https://|git@)[A-Za-z0-9._:/@-]+$`)
)

type gitChange struct {
	Code string `json:"code"`
	Path string `json:"path"`
}

type gitCommit struct {
	Hash    string `json:"hash"`
	Author  string `json:"author"`
	RelDate string `json:"relDate"`
	Message string `json:"message"`
}

func extractGitHubSlug(remoteURL string) string {
	u := strings.TrimSpace(remoteURL)
	u = strings.TrimSuffix(u, ".git")
	if strings.HasPrefix(u, "git@github.com:") {
		slug := strings.TrimPrefix(u, "git@github.com:")
		if validGitHubSlug.MatchString(slug) {
			return slug
		}
	}
	if idx := strings.Index(u, "github.com/"); idx != -1 {
		slug := u[idx+len("github.com/"):]
		if validGitHubSlug.MatchString(slug) {
			return slug
		}
	}
	return ""
}

func maskGitRemoteURL(u string) string {
	if idx := strings.Index(u, "@"); idx != -1 && strings.HasPrefix(u, "https://") {
		return "https://***@" + u[idx+1:]
	}
	return u
}

func parseGitPorcelain(out string) []gitChange {
	changes := []gitChange{}
	for _, ln := range strings.Split(out, "\n") {
		if len(ln) < 3 {
			continue
		}
		var code, p string
		if len(ln) >= 4 && ln[2] == ' ' {
			code = strings.TrimSpace(ln[:2])
			p = strings.TrimSpace(ln[3:])
		} else if ln[1] == ' ' {
			code = strings.TrimSpace(ln[:1])
			p = strings.TrimSpace(ln[2:])
		}
		if p != "" {
			changes = append(changes, gitChange{Code: code, Path: p})
		}
	}
	return changes
}

func parseGitLog(out string) []gitCommit {
	commits := []gitCommit{}
	for _, ln := range strings.Split(out, "\n") {
		ln = strings.TrimSpace(ln)
		if ln == "" {
			continue
		}
		parts := strings.SplitN(ln, "|", 4)
		if len(parts) == 4 {
			commits = append(commits, gitCommit{
				Hash:    parts[0],
				Author:  parts[1],
				RelDate: parts[2],
				Message: parts[3],
			})
		}
	}
	return commits
}

func discoverGitRepos(baseDir string) []string {
	repos := []string{}
	seen := map[string]bool{}
	addIfGit := func(dir string) {
		if seen[dir] {
			return
		}
		if st, err := os.Stat(filepath.Join(dir, ".git")); err == nil && st.IsDir() {
			seen[dir] = true
			repos = append(repos, dir)
		}
	}
	addIfGit(baseDir)
	if entries, err := os.ReadDir(baseDir); err == nil {
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			sub := filepath.Join(baseDir, e.Name())
			addIfGit(sub)
			if len(repos) >= 12 {
				break
			}
			if subEntries, err := os.ReadDir(sub); err == nil {
				for _, se := range subEntries {
					if se.IsDir() && !strings.HasPrefix(se.Name(), ".") {
						addIfGit(filepath.Join(sub, se.Name()))
					}
					if len(repos) >= 15 {
						break
					}
				}
			}
		}
	}
	return repos
}

func resolveGitRepoPath(r *http.Request, rawPath string) (string, error) {
	baseRoot, err := safePathForReq(r, "")
	if err != nil {
		return "", err
	}
	cleaned := filepath.Clean(strings.TrimSpace(rawPath))
	if filepath.IsAbs(cleaned) {
		if cleaned == baseRoot || baseRoot == "/" || strings.HasPrefix(cleaned, baseRoot+string(os.PathSeparator)) {
			return cleaned, nil
		}
	}
	return safePathForReq(r, rawPath)
}

func handleGitStatus(w http.ResponseWriter, r *http.Request) {
	if _, err := exec.LookPath("git"); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"gitInstalled": false, "repos": []string{}})
		return
	}

	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	baseDir, err := safePathForReq(r, "")
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if reqPath != "" {
		resolved, err := resolveGitRepoPath(r, reqPath)
		if err != nil {
			writeErr(w, http.StatusForbidden, err.Error())
			return
		}
		baseDir = resolved
	}

	repos := discoverGitRepos(baseDir)
	if len(repos) == 0 && baseDir != workspaceRoot {
		repos = discoverGitRepos(workspaceRoot)
	}
	topOut, err := runCmdOut(4*time.Second, "git", "-C", baseDir, "rev-parse", "--show-toplevel")
	if err != nil && reqPath == "" && len(repos) > 0 {
		baseDir = repos[0]
		topOut, err = runCmdOut(4*time.Second, "git", "-C", baseDir, "rev-parse", "--show-toplevel")
	}
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"gitInstalled": true,
			"isRepo":       false,
			"repos":        repos,
			"path":         baseDir,
		})
		return
	}
	repoRoot := strings.TrimSpace(topOut)
	if _, err := safePathForReq(r, repoRoot); err != nil {
		// Allow workspaceRoot itself or subdirectories
		if repoRoot != workspaceRoot && !strings.HasPrefix(repoRoot, workspaceRoot+string(os.PathSeparator)) {
			writeErr(w, http.StatusForbidden, "repository outside allowed workspace")
			return
		}
	}

	branchOut, _ := runCmdOut(3*time.Second, "git", "-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD")
	branchesOut, _ := runCmdOut(3*time.Second, "git", "-C", repoRoot, "branch", "--format=%(refname:short)")
	remoteOut, _ := runCmdOut(3*time.Second, "git", "-C", repoRoot, "remote", "get-url", "origin")
	statusOut, _ := runCmdOut(5*time.Second, "git", "-C", repoRoot, "status", "--porcelain=v1")
	logOut, _ := runCmdOut(5*time.Second, "git", "-C", repoRoot, "log", "-n", "15", "--pretty=format:%h|%an|%ar|%s")

	branches := []string{}
	for _, b := range strings.Split(branchesOut, "\n") {
		b = strings.TrimSpace(b)
		if b != "" {
			branches = append(branches, b)
		}
	}
	remoteClean := maskGitRemoteURL(strings.TrimSpace(remoteOut))

	writeJSON(w, http.StatusOK, map[string]any{
		"gitInstalled": true,
		"isRepo":       true,
		"repos":        repos,
		"repoRoot":     repoRoot,
		"branch":       strings.TrimSpace(branchOut),
		"branches":     branches,
		"remoteUrl":    remoteClean,
		"githubSlug":   extractGitHubSlug(remoteClean),
		"changes":      parseGitPorcelain(statusOut),
		"commits":      parseGitLog(logOut),
	})
}

func handleGitDiff(w http.ResponseWriter, r *http.Request) {
	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	file := strings.TrimSpace(r.URL.Query().Get("file"))
	if reqPath == "" {
		writeErr(w, http.StatusBadRequest, "path required")
		return
	}
	repoRoot, err := resolveGitRepoPath(r, reqPath)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	args := []string{"-C", repoRoot, "diff"}
	if file != "" && !strings.HasPrefix(file, "-") {
		args = append(args, "--", file)
	}
	out, _ := runCmdOut(5*time.Second, "git", args...)
	if strings.TrimSpace(out) == "" && file != "" && !strings.HasPrefix(file, "-") {
		out, _ = runCmdOut(5*time.Second, "git", "-C", repoRoot, "diff", "--cached", "--", file)
	}
	writeJSON(w, http.StatusOK, map[string]any{"diff": out})
}

func handleGitAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Action  string `json:"action"`
		Path    string `json:"path"`
		Branch  string `json:"branch"`
		Message string `json:"message"`
		URL     string `json:"url"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	action := strings.TrimSpace(req.Action)
	if action == "clone" {
		cloneURL := strings.TrimSpace(req.URL)
		if !validGitCloneURL.MatchString(cloneURL) {
			writeErr(w, http.StatusBadRequest, "invalid git clone URL")
			return
		}
		targetDir, err := safePathForReq(r, req.Path)
		if err != nil {
			writeErr(w, http.StatusForbidden, err.Error())
			return
		}
		out, err := runCmdOut(90*time.Second, "git", "clone", cloneURL, targetDir)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, strings.TrimSpace(out))
			return
		}
		logAudit(r, "git_clone", targetDir, cloneURL)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": strings.TrimSpace(out)})
		return
	}

	repoRoot, err := resolveGitRepoPath(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}

	var out string
	switch action {
	case "fetch":
		out, err = runCmdOut(30*time.Second, "git", "-C", repoRoot, "fetch", "--all")
	case "pull":
		out, err = runCmdOut(45*time.Second, "git", "-C", repoRoot, "pull")
	case "push":
		out, err = runCmdOut(45*time.Second, "git", "-C", repoRoot, "push")
	case "checkout":
		br := strings.TrimSpace(req.Branch)
		if !validGitRefRe.MatchString(br) || strings.HasPrefix(br, "-") {
			writeErr(w, http.StatusBadRequest, "invalid branch name")
			return
		}
		out, err = runCmdOut(15*time.Second, "git", "-C", repoRoot, "checkout", br)
	case "commit":
		msg := strings.TrimSpace(req.Message)
		if msg == "" {
			writeErr(w, http.StatusBadRequest, "commit message required")
			return
		}
		if outAdd, addErr := runCmdOut(15*time.Second, "git", "-C", repoRoot, "add", "-A"); addErr != nil {
			writeErr(w, http.StatusInternalServerError, strings.TrimSpace(outAdd))
			return
		}
		out, err = runCmdOut(15*time.Second, "git", "-C", repoRoot, "commit", "-m", msg)
	default:
		writeErr(w, http.StatusBadRequest, "unsupported git action")
		return
	}

	if err != nil {
		writeErr(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	logAudit(r, "git_"+action, repoRoot, "")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": strings.TrimSpace(out)})
}

func handleGitHubInfo(w http.ResponseWriter, r *http.Request) {
	slug := strings.TrimSpace(r.URL.Query().Get("slug"))
	if !validGitHubSlug.MatchString(slug) {
		writeErr(w, http.StatusBadRequest, "invalid GitHub owner/repo slug")
		return
	}
	client := &http.Client{Timeout: 5 * time.Second}
	fetchGH := func(endpoint string, dst any) error {
		req, _ := http.NewRequest(http.MethodGet, "https://api.github.com/"+endpoint, nil)
		req.Header.Set("Accept", "application/vnd.github+json")
		req.Header.Set("User-Agent", "WasmOS")
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("GitHub API HTTP %d", resp.StatusCode)
		}
		return json.NewDecoder(resp.Body).Decode(dst)
	}

	var repo map[string]any
	if err := fetchGH("repos/"+slug, &repo); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"available": false, "error": err.Error()})
		return
	}
	var pulls []map[string]any
	_ = fetchGH("repos/"+slug+"/pulls?state=open&per_page=10", &pulls)
	var issues []map[string]any
	_ = fetchGH("repos/"+slug+"/issues?state=open&per_page=10", &issues)

	prList := []map[string]any{}
	for _, p := range pulls {
		prList = append(prList, map[string]any{
			"number": p["number"],
			"title":  p["title"],
			"url":    p["html_url"],
		})
	}
	issueList := []map[string]any{}
	for _, it := range issues {
		if it["pull_request"] != nil {
			continue
		}
		issueList = append(issueList, map[string]any{
			"number": it["number"],
			"title":  it["title"],
			"url":    it["html_url"],
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"available":   true,
		"fullName":    repo["full_name"],
		"description": repo["description"],
		"stars":       repo["stargazers_count"],
		"forks":       repo["forks_count"],
		"openIssues":  repo["open_issues_count"],
		"htmlUrl":     repo["html_url"],
		"pulls":       prList,
		"issues":      issueList,
	})
}
