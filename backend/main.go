package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
	"github.com/gorilla/websocket"
)

var workspaceRoot string
var webRoot string

type FileEntry struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	IsDir      bool   `json:"isDir"`
	Size       int64  `json:"size"`
	ModeOctal  string `json:"modeOctal"`
	ModeInt    uint32 `json:"modeInt"`
	PermString string `json:"permString"`
	Owner      string `json:"owner"`
	Group      string `json:"group"`
	Writable   bool   `json:"writable"`
	ModTime    int64  `json:"modTime"`
}

type SysInfo struct {
	Hostname    string   `json:"hostname"`
	User        string   `json:"user"`
	OS          string   `json:"os"`
	Arch        string   `json:"arch"`
	Distro      string   `json:"distro"`
	Root        string   `json:"root"`
	IsSuperUser bool     `json:"isSuperUser"`
	Groups      []string `json:"groups,omitempty"`
	AllowedDirs []string `json:"allowedDirs,omitempty"`
}

type ListeningPort struct {
	Port  int    `json:"port"`
	Addr  string `json:"addr"`
	Proto string `json:"proto"`
}

var demoMu sync.Mutex
var demoStarted bool

var cpuMu sync.Mutex
var prevCPUTotal uint64
var prevCPUIdle uint64

func readCPUPercent() (float64, string) {
	data, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0, ""
	}
	var total, idle uint64
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "cpu ") {
			fields := strings.Fields(line)
			for i := 1; i < len(fields); i++ {
				v, _ := strconv.ParseUint(fields[i], 10, 64)
				total += v
				if i == 4 || i == 5 { // idle + iowait
					idle += v
				}
			}
			break
		}
	}

	cpuMu.Lock()
	defer cpuMu.Unlock()
	pct := 0.0
	if prevCPUTotal > 0 && total > prevCPUTotal {
		dt := float64(total - prevCPUTotal)
		di := float64(idle - prevCPUIdle)
		if dt > 0 {
			pct = ((dt - di) / dt) * 100.0
		}
	}
	prevCPUTotal = total
	prevCPUIdle = idle

	load := ""
	if ldata, err := os.ReadFile("/proc/loadavg"); err == nil {
		lf := strings.Fields(string(ldata))
		if len(lf) >= 3 {
			load = strings.Join(lf[:3], " ")
		}
	}
	return pct, load
}

func readMemInfo() (usedMB float64, totalMB float64, pct float64) {
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, 0, 0
	}
	var totalKB, availKB uint64
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "MemTotal:") {
			f := strings.Fields(line)
			if len(f) >= 2 {
				totalKB, _ = strconv.ParseUint(f[1], 10, 64)
			}
		} else if strings.HasPrefix(line, "MemAvailable:") {
			f := strings.Fields(line)
			if len(f) >= 2 {
				availKB, _ = strconv.ParseUint(f[1], 10, 64)
			}
		}
	}
	if totalKB == 0 {
		return 0, 0, 0
	}
	usedKB := totalKB - availKB
	return float64(usedKB) / 1024.0, float64(totalKB) / 1024.0, (float64(usedKB) / float64(totalKB)) * 100.0
}

func readDiskInfo(path string) (usedGB float64, totalGB float64, pct float64) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil || st.Blocks == 0 {
		return 0, 0, 0
	}
	totalBytes := float64(st.Blocks) * float64(st.Bsize)
	availBytes := float64(st.Bavail) * float64(st.Bsize)
	usedBytes := totalBytes - availBytes
	gb := 1024.0 * 1024.0 * 1024.0
	return usedBytes / gb, totalBytes / gb, (usedBytes / totalBytes) * 100.0
}

func handleMetrics(w http.ResponseWriter, r *http.Request) {
	cpuPct, load := readCPUPercent()
	memUsed, memTotal, memPct := readMemInfo()
	diskUsed, diskTotal, diskPct := readDiskInfo(workspaceRoot)

	writeJSON(w, http.StatusOK, map[string]any{
		"cpuPercent":  cpuPct,
		"cpuCores":    runtime.NumCPU(),
		"loadAvg":     load,
		"memUsedMB":   memUsed,
		"memTotalMB":  memTotal,
		"memPercent":  memPct,
		"diskUsedGB":  diskUsed,
		"diskTotalGB": diskTotal,
		"diskPercent": diskPct,
	})
}

func runReadOnlyCmd(timeout time.Duration, name string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	out, err := cmd.CombinedOutput()
	s := strings.TrimSpace(string(out))
	if err != nil && s == "" {
		return err.Error()
	}
	return s
}

func readSSHDSummary() map[string]string {
	res := map[string]string{
		"port":           "22 (default)",
		"permitRoot":     "unknown",
		"passwordAuth":   "unknown",
	}
	data, err := os.ReadFile("/etc/ssh/sshd_config")
	if err != nil {
		return res
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		switch strings.ToLower(f[0]) {
		case "port":
			res["port"] = f[1]
		case "permitrootlogin":
			res["permitRoot"] = f[1]
		case "passwordauthentication":
			res["passwordAuth"] = f[1]
		}
	}
	return res
}

func handleDiagnostics(w http.ResponseWriter, r *http.Request) {
	// 1. Top processes (GNU ps on Ubuntu vs BusyBox ps on Alpine)
	effUser := resolveEffectiveUser(r)
	isSuper := isEffectiveSuperUser(r)
	procs := runReadOnlyCmd(3*time.Second, "sh", "-c", "if ps -eo pid --sort=-%cpu >/dev/null 2>&1; then ps -eo pid,user,%cpu,%mem,comm --sort=-%cpu | head -n 41; else ps -o pid,user,comm | head -n 41; fi")
	if !isSuper && procs != "" {
		lines := strings.Split(procs, "\n")
		filtered := []string{}
		if len(lines) > 0 {
			filtered = append(filtered, lines[0])
			for _, ln := range lines[1:] {
				fields := strings.Fields(ln)
				if len(fields) >= 2 && fields[1] == effUser {
					filtered = append(filtered, ln)
				}
			}
		}
		procs = strings.Join(filtered, "\n")
	}

	// 2. Systemd failed & active services (if available)
	services := ""
	if _, err := exec.LookPath("systemctl"); err == nil {
		services = runReadOnlyCmd(3*time.Second, "sh", "-c", "systemctl list-units --type=service --state=running,failed --no-pager --no-legend 2>/dev/null | head -n 25")
	}

	// 3. Docker containers (read-only)
	dockerOut := ""
	if _, err := exec.LookPath("docker"); err == nil {
		out, derr := runDocker(3*time.Second, "ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}")
		if derr != nil && out == "" {
			out = derr.Error()
		}
		lines := strings.Split(out, "\n")
		if len(lines) > 30 {
			lines = lines[:30]
		}
		dockerOut = strings.Join(lines, "\n")
	}

	// 4. Disk & Inode health
	diskDF := runReadOnlyCmd(2*time.Second, "sh", "-c", "df -hP 2>/dev/null | head -n 15")
	inodeDF := runReadOnlyCmd(2*time.Second, "sh", "-c", "df -iP 2>/dev/null | head -n 15")

	// 5. Active sessions & SSH config summary
	whoOut := runReadOnlyCmd(2*time.Second, "who")
	sshd := readSSHDSummary()

	// 6. Listening ports
	seen := map[int]bool{}
	var ports []ListeningPort
	for _, p := range append(parseProcNetTCP("/proc/net/tcp", "tcp"), parseProcNetTCP("/proc/net/tcp6", "tcp6")...) {
		if !seen[p.Port] {
			seen[p.Port] = true
			ports = append(ports, p)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"processes": procs,
		"services":  services,
		"docker":    dockerOut,
		"diskDF":    diskDF,
		"inodeDF":   inodeDF,
		"who":       whoOut,
		"sshd":      sshd,
		"ports":     ports,
	})
}

type LogSource struct {
	Label string `json:"label"`
	Path  string `json:"path"`
	Size  int64  `json:"size"`
}

func handleLogSources(w http.ResponseWriter, r *http.Request) {
	candidates := []string{
		"/var/log/syslog",
		"/var/log/auth.log",
		"/var/log/nginx/error.log",
		"/var/log/nginx/access.log",
		"/var/log/kern.log",
		"/home/ubuntu/wasmos/wasmos.log",
	}
	seen := map[string]bool{}
	var sources []LogSource

	if _, err := exec.LookPath("journalctl"); err == nil {
		sources = append(sources, LogSource{Label: "systemd journal (journalctl)", Path: "journalctl", Size: 0})
	}

	addIfReadable := func(p string) {
		if seen[p] {
			return
		}
		info, err := os.Stat(p)
		if err != nil || info.IsDir() {
			return
		}
		f, err := os.Open(p)
		if err != nil {
			return
		}
		_ = f.Close()
		seen[p] = true
		sources = append(sources, LogSource{Label: p, Path: p, Size: info.Size()})
	}

	for _, c := range candidates {
		addIfReadable(c)
	}

	// Scan workspaceRoot up to depth 2 for *.log files
	if entries, err := os.ReadDir(workspaceRoot); err == nil {
		for _, e := range entries {
			p := filepath.Join(workspaceRoot, e.Name())
			if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".log") {
				addIfReadable(p)
			} else if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
				if sub, err := os.ReadDir(p); err == nil {
					for _, se := range sub {
						if !se.IsDir() && strings.HasSuffix(strings.ToLower(se.Name()), ".log") {
							addIfReadable(filepath.Join(p, se.Name()))
						}
					}
				}
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"sources": sources})
}

func handleLogTail(w http.ResponseWriter, r *http.Request) {
	source := strings.TrimSpace(r.URL.Query().Get("source"))
	linesCount := 200
	if n, err := strconv.Atoi(r.URL.Query().Get("lines")); err == nil && n > 0 && n <= 1000 {
		linesCount = n
	}

	if source == "" {
		writeErr(w, http.StatusBadRequest, "source required")
		return
	}

	if source == "journalctl" {
		if !isEffectiveSuperUser(r) {
			writeErr(w, http.StatusForbidden, "superuser privileges required for system journal")
			return
		}
		out := runReadOnlyCmd(3*time.Second, "journalctl", "-n", strconv.Itoa(linesCount), "--no-pager")
		writeJSON(w, http.StatusOK, map[string]any{"source": source, "content": out})
		return
	}

	clean := filepath.Clean(source)
	if !isEffectiveSuperUser(r) {
		userRoot := resolveUserRoot(r)
		if clean != userRoot && !strings.HasPrefix(clean, strings.TrimRight(userRoot, "/")+"/") {
			writeErr(w, http.StatusForbidden, "restricted user can only view logs inside home directory")
			return
		}
	}
	f, err := os.Open(clean)
	if err != nil {
		if os.IsPermission(err) && os.Geteuid() != 0 {
			out, serr := runPrivileged(4*time.Second, "tail", "-n", strconv.Itoa(linesCount), clean)
			if serr == nil {
				writeJSON(w, http.StatusOK, map[string]any{"source": source, "content": out})
				return
			}
		}
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil || info.IsDir() {
		writeErr(w, http.StatusBadRequest, "invalid log file")
		return
	}

	const maxTailBytes int64 = 512 * 1024
	offset := int64(0)
	if info.Size() > maxTailBytes {
		offset = info.Size() - maxTailBytes
	}
	_, _ = f.Seek(offset, io.SeekStart)
	data, err := io.ReadAll(io.LimitReader(f, maxTailBytes))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	allLines := strings.Split(strings.TrimRight(string(data), "\r\n"), "\n")
	if len(allLines) > linesCount {
		allLines = allLines[len(allLines)-linesCount:]
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"source":  clean,
		"size":    info.Size(),
		"content": strings.Join(allLines, "\n"),
	})
}

func safePathForReq(r *http.Request, rel string) (string, error) {
	root := resolveUserRoot(r)
	cleaned := filepath.Clean("/" + rel)
	if !isEffectiveSuperUser(r) {
		effUser := resolveEffectiveUser(r)
		// Check if path targets an allowed group directory for this restricted user
		for _, gdir := range getUserAllowedGroupDirs(effUser) {
			absG, err := filepath.Abs(gdir)
			if err != nil {
				continue
			}
			gPrefix := absG
			if !strings.HasSuffix(gPrefix, string(filepath.Separator)) {
				gPrefix += string(filepath.Separator)
			}
			if cleaned == absG || strings.HasPrefix(cleaned, gPrefix) {
				absTarget, err := filepath.Abs(cleaned)
				if err == nil && (absTarget == absG || strings.HasPrefix(absTarget, gPrefix)) {
					return absTarget, nil
				}
			}
		}
		if root != "/" && (cleaned == root || strings.HasPrefix(cleaned, strings.TrimRight(root, "/")+"/")) {
			cleaned = strings.TrimPrefix(cleaned, root)
			if cleaned == "" {
				cleaned = "/"
			}
		}
	}
	target := filepath.Join(root, cleaned)
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	prefix := absRoot
	if !strings.HasSuffix(prefix, string(filepath.Separator)) {
		prefix += string(filepath.Separator)
	}
	if absTarget != absRoot && !strings.HasPrefix(absTarget, prefix) {
		return "", fmt.Errorf("invalid path outside user workspace")
	}
	return absTarget, nil
}

func safePath(rel string) (string, error) {
	return safePathForReq(nil, rel)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func handleList(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	target, err := safePathForReq(r, rel)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	effUser := resolveEffectiveUser(r)
	isSuper := isEffectiveSuperUser(r)
	effGroups := map[string]bool{}
	for _, g := range getUserGroups(effUser) {
		effGroups[g] = true
	}

	entries, err := os.ReadDir(target)
	if err != nil {
		if os.IsPermission(err) && os.Geteuid() != 0 {
			py := `import os,stat,pwd,grp,json,sys
p=sys.argv[1]; r=sys.argv[2]
out=[]
for n in os.listdir(p):
 fp=os.path.join(p,n)
 try: st=os.lstat(fp)
 except: continue
 isdir=stat.S_ISDIR(st.st_mode)
 perm=stat.S_IMODE(st.st_mode)
 try: owner=pwd.getpwuid(st.st_uid).pw_name
 except: owner=str(st.st_uid)
 try: group=grp.getgrgid(st.st_gid).gr_name
 except: group=str(st.st_gid)
 rp=os.path.relpath(fp,r).replace(os.sep,"/")
 rp="/" if rp=="." else "/"+rp
 out.append({"name":n,"path":rp,"isDir":isdir,"size":0 if isdir else st.st_size,"modeOctal":f"{perm:04o}","modeInt":perm,"permString":stat.filemode(st.st_mode),"owner":owner,"group":group,"writable":True,"modTime":int(st.st_mtime)})
print(json.dumps(out))`
			out, serr := runPrivileged(5*time.Second, "python3", "-c", py, target, workspaceRoot)
			if serr == nil {
				var list []FileEntry
				if jerr := json.Unmarshal([]byte(out), &list); jerr == nil {
					writeJSON(w, http.StatusOK, map[string]any{
						"path":    filepath.ToSlash(filepath.Clean("/" + rel)),
						"entries": list,
					})
					return
				}
			}
		}
		status := http.StatusInternalServerError
		if os.IsPermission(err) {
			status = http.StatusForbidden
		}
		writeErr(w, status, err.Error())
		return
	}

	uidCache := map[uint32]string{}
	gidCache := map[uint32]string{}
	result := make([]FileEntry, 0, len(entries))
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			continue
		}
		perm := info.Mode().Perm()
		owner := "-"
		group := "-"
		if st, ok := info.Sys().(*syscall.Stat_t); ok {
			if cached, exists := uidCache[st.Uid]; exists {
				owner = cached
			} else {
				uidStr := strconv.FormatUint(uint64(st.Uid), 10)
				if u, err := user.LookupId(uidStr); err == nil && u.Username != "" {
					owner = u.Username
				} else {
					owner = uidStr
				}
				uidCache[st.Uid] = owner
			}
			if cachedG, exists := gidCache[st.Gid]; exists {
				group = cachedG
			} else {
				gidStr := strconv.FormatUint(uint64(st.Gid), 10)
				if g, err := user.LookupGroupId(gidStr); err == nil && g.Name != "" {
					group = g.Name
				} else {
					group = gidStr
				}
				gidCache[st.Gid] = group
			}
		}
		writable := isSuper || (owner == effUser && (perm&0200 != 0)) || (effGroups[group] && (perm&0020 != 0)) || (perm&0002 != 0)
		relPath, _ := filepath.Rel(workspaceRoot, filepath.Join(target, entry.Name()))
		relPath = "/" + filepath.ToSlash(relPath)
		result = append(result, FileEntry{
			Name:       entry.Name(),
			Path:       relPath,
			IsDir:      entry.IsDir(),
			Size:       info.Size(),
			ModeOctal:  fmt.Sprintf("%04o", perm),
			ModeInt:    uint32(perm),
			PermString: info.Mode().String(),
			Owner:      owner,
			Group:      group,
			Writable:   writable,
			ModTime:    info.ModTime().Unix(),
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"path":    filepath.ToSlash(filepath.Clean("/" + rel)),
		"entries": result,
	})
}

func handleFind(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	if q == "" {
		writeErr(w, http.StatusBadRequest, "query q required")
		return
	}
	target, err := safePathForReq(r, rel)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()

	uidCache := map[uint32]string{}
	results := make([]FileEntry, 0, 32)
	const maxResults = 100

	_ = filepath.WalkDir(target, func(p string, d os.DirEntry, werr error) error {
		if ctx.Err() != nil || len(results) >= maxResults {
			return filepath.SkipAll
		}
		if werr != nil {
			return nil
		}
		if p == target {
			return nil
		}
		if d.IsDir() {
			// Skip virtual Linux pseudo-filesystems and noisy vendor dirs
			if p == "/proc" || p == "/sys" || p == "/dev" || p == "/run" {
				return filepath.SkipDir
			}
			name := d.Name()
			if name == "node_modules" || name == ".git" {
				return filepath.SkipDir
			}
		}
		if !strings.Contains(strings.ToLower(d.Name()), q) {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		perm := info.Mode().Perm()
		owner := "-"
		if st, ok := info.Sys().(*syscall.Stat_t); ok {
			if cached, exists := uidCache[st.Uid]; exists {
				owner = cached
			} else {
				uidStr := strconv.FormatUint(uint64(st.Uid), 10)
				if u, err := user.LookupId(uidStr); err == nil && u.Username != "" {
					owner = u.Username
				} else {
					owner = uidStr
				}
				uidCache[st.Uid] = owner
			}
		}
		relPath, _ := filepath.Rel(workspaceRoot, p)
		relPath = "/" + filepath.ToSlash(relPath)
		results = append(results, FileEntry{
			Name:       strings.TrimPrefix(relPath, "/"),
			Path:       relPath,
			IsDir:      d.IsDir(),
			Size:       info.Size(),
			ModeOctal:  fmt.Sprintf("%04o", perm),
			ModeInt:    uint32(perm),
			PermString: info.Mode().String(),
			Owner:      owner,
			ModTime:    info.ModTime().Unix(),
		})
		return nil
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"path":      filepath.ToSlash(filepath.Clean("/" + rel)),
		"query":     q,
		"truncated": len(results) >= maxResults,
		"entries":   results,
	})
}

func canUserWritePath(r *http.Request, target string) bool {
	if isEffectiveSuperUser(r) {
		return true
	}
	effUser := resolveEffectiveUser(r)
	info, err := os.Stat(target)
	if err != nil {
		// Creating new entry: check parent dir write bit
		parentInfo, perr := os.Stat(filepath.Dir(target))
		if perr != nil {
			return false
		}
		info = parentInfo
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return true
	}
	perm := info.Mode().Perm()
	uInfo, uok := lookupUserInfo(effUser)
	if uok && int(st.Uid) == uInfo.UID && (perm&0200 != 0) {
		return true
	}
	if g, gerr := user.LookupGroupId(strconv.FormatUint(uint64(st.Gid), 10)); gerr == nil {
		for _, ug := range getUserGroups(effUser) {
			if ug == g.Name && (perm&0020 != 0) {
				return true
			}
		}
	}
	return perm&0002 != 0
}

func applyCreatedOwnership(r *http.Request, target string, isDir bool) {
	if os.Geteuid() != 0 {
		return
	}
	effUser := resolveEffectiveUser(r)
	if effUser == "" || effUser == "root" {
		return
	}
	uInfo, ok := lookupUserInfo(effUser)
	if !ok {
		return
	}
	gid := uInfo.GID
	parentInfo, perr := os.Stat(filepath.Dir(target))
	if perr == nil && (parentInfo.Mode()&os.ModeSetgid != 0) {
		if pst, ok := parentInfo.Sys().(*syscall.Stat_t); ok {
			gid = int(pst.Gid)
			if isDir {
				_ = os.Chmod(target, 02770)
			} else {
				_ = os.Chmod(target, 0660)
			}
		}
	}
	_ = os.Chown(target, uInfo.UID, gid)
}

func handleMkdir(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	target, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if !canUserWritePath(r, target) {
		writeErr(w, http.StatusForbidden, "permission denied (DAC write check)")
		return
	}
	if err := os.MkdirAll(target, 0755); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	applyCreatedOwnership(r, target, true)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleTouch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	target, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	if !canUserWritePath(r, target) {
		writeErr(w, http.StatusForbidden, "permission denied (DAC write check)")
		return
	}
	_, statErr := os.Stat(target)
	isNew := os.IsNotExist(statErr)
	mode := os.FileMode(0644)
	if info, err := os.Stat(target); err == nil {
		mode = info.Mode().Perm()
	}
	if err := os.WriteFile(target, []byte(req.Content), mode); err != nil {
		if os.IsPermission(err) && os.Geteuid() != 0 {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, "sudo", "-n", "tee", target)
			cmd.Stdin = strings.NewReader(req.Content)
			if serr := cmd.Run(); serr == nil {
				writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
				return
			}
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if isNew {
		applyCreatedOwnership(r, target, false)
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleRename(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		OldPath string `json:"oldPath"`
		NewPath string `json:"newPath"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	src, err := safePathForReq(r, req.OldPath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	dst, err := safePathForReq(r, req.NewPath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	absRoot, _ := filepath.Abs(workspaceRoot)
	if src == absRoot || dst == absRoot {
		writeErr(w, http.StatusBadRequest, "cannot rename workspace root")
		return
	}
	if err := os.Rename(src, dst); err != nil {
		if os.IsPermission(err) && os.Geteuid() != 0 {
			if out, serr := runPrivileged(5*time.Second, "mv", src, dst); serr == nil {
				writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
				return
			} else {
				writeErr(w, http.StatusInternalServerError, out)
				return
			}
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	target, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	absRoot, _ := filepath.Abs(workspaceRoot)
	if target == absRoot {
		writeErr(w, http.StatusBadRequest, "cannot delete workspace root")
		return
	}
	if err := os.RemoveAll(target); err != nil {
		if os.IsPermission(err) && os.Geteuid() != 0 {
			if out, serr := runPrivileged(5*time.Second, "rm", "-rf", target); serr == nil {
				writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
				return
			} else {
				writeErr(w, http.StatusInternalServerError, out)
				return
			}
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleChmod(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Path      string `json:"path"`
		Mode      string `json:"mode"`
		Recursive bool   `json:"recursive"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	target, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	modeStr := strings.TrimSpace(req.Mode)
	parsed, err := strconv.ParseUint(modeStr, 8, 32)
	if err != nil || parsed > 07777 {
		writeErr(w, http.StatusBadRequest, "invalid octal mode (expected 0000-7777)")
		return
	}
	if req.Recursive {
		args := []string{"-R", fmt.Sprintf("%04o", parsed), target}
		if out, rerr := runPrivileged(10*time.Second, "chmod", args...); rerr != nil {
			writeErr(w, http.StatusInternalServerError, "chmod -R failed: "+out)
			return
		}
	} else {
		if err := os.Chmod(target, os.FileMode(parsed)); err != nil {
			if out, rerr := runPrivileged(5*time.Second, "chmod", fmt.Sprintf("%04o", parsed), target); rerr != nil {
				writeErr(w, http.StatusForbidden, err.Error()+" "+out)
				return
			}
		}
	}
	logAudit(r, "fs_chmod", target, fmt.Sprintf("mode=%04o,recursive=%v", parsed, req.Recursive))
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleChown(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required for chown")
		return
	}
	var req struct {
		Path      string `json:"path"`
		Owner     string `json:"owner"`
		Group     string `json:"group"`
		Recursive bool   `json:"recursive"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	target, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusForbidden, err.Error())
		return
	}
	owner := strings.TrimSpace(req.Owner)
	group := strings.TrimSpace(req.Group)
	if owner != "" && !validLinuxUserRe.MatchString(owner) {
		writeErr(w, http.StatusBadRequest, "invalid owner")
		return
	}
	if group != "" && !validLinuxUserRe.MatchString(group) {
		writeErr(w, http.StatusBadRequest, "invalid group")
		return
	}
	spec := owner
	if group != "" {
		spec += ":" + group
	}
	if spec == "" {
		writeErr(w, http.StatusBadRequest, "owner or group required")
		return
	}
	args := []string{}
	if req.Recursive {
		args = append(args, "-R")
	}
	args = append(args, spec, target)
	if out, err := runPrivileged(10*time.Second, "chown", args...); err != nil {
		writeErr(w, http.StatusInternalServerError, "chown failed: "+out)
		return
	}
	logAudit(r, "fs_chown", target, fmt.Sprintf("spec=%s,recursive=%v", spec, req.Recursive))
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleFsACL(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		rel := r.URL.Query().Get("path")
		target, err := safePathForReq(r, rel)
		if err != nil {
			writeErr(w, http.StatusForbidden, err.Error())
			return
		}
		if _, err := exec.LookPath("getfacl"); err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"available": false, "entries": []any{}, "raw": "getfacl not installed on this host"})
			return
		}
		out := runReadOnlyCmd(3*time.Second, "getfacl", "-p", target)
		entries := []map[string]string{}
		for _, ln := range strings.Split(out, "\n") {
			ln = strings.TrimSpace(ln)
			if ln == "" || strings.HasPrefix(ln, "#") {
				continue
			}
			parts := strings.SplitN(ln, ":", 3)
			if len(parts) == 3 && parts[1] != "" {
				entries = append(entries, map[string]string{
					"type":  parts[0],
					"name":  parts[1],
					"perms": parts[2],
				})
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"available": true, "entries": entries, "raw": out})
	case http.MethodPost:
		var req struct {
			Path   string `json:"path"`
			Type   string `json:"type"` // user | group
			Name   string `json:"name"`
			Perms  string `json:"perms"` // rwx | r-x | rw- | r-- | ---
			Remove bool   `json:"remove"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		target, err := safePathForReq(r, req.Path)
		if err != nil {
			writeErr(w, http.StatusForbidden, err.Error())
			return
		}
		if !isEffectiveSuperUser(r) {
			writeErr(w, http.StatusForbidden, "superuser privileges required for ACL changes")
			return
		}
		if _, err := exec.LookPath("setfacl"); err != nil {
			writeErr(w, http.StatusBadRequest, "setfacl not installed (install acl package)")
			return
		}
		typ := "u"
		if req.Type == "group" {
			typ = "g"
		}
		name := strings.TrimSpace(req.Name)
		if !validLinuxUserRe.MatchString(name) {
			writeErr(w, http.StatusBadRequest, "invalid user or group name")
			return
		}
		if req.Remove {
			if out, err := runPrivileged(5*time.Second, "setfacl", "-x", typ+":"+name, target); err != nil {
				writeErr(w, http.StatusBadRequest, "setfacl -x failed: "+out)
				return
			}
			logAudit(r, "fs_acl_remove", target, typ+":"+name)
		} else {
			perms := strings.TrimSpace(req.Perms)
			if perms == "" {
				perms = "r--"
			}
			if out, err := runPrivileged(5*time.Second, "setfacl", "-m", typ+":"+name+":"+perms, target); err != nil {
				writeErr(w, http.StatusBadRequest, "setfacl -m failed: "+out)
				return
			}
			logAudit(r, "fs_acl_set", target, typ+":"+name+":"+perms)
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
	}
}

func handleProcKill(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		PID    int    `json:"pid"`
		Signal string `json:"signal"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.PID < 1 {
		writeErr(w, http.StatusBadRequest, "invalid PID")
		return
	}
	effUser := resolveEffectiveUser(r)
	isSuper := isEffectiveSuperUser(r)
	if !isSuper {
		owner := strings.TrimSpace(runReadOnlyCmd(2*time.Second, "ps", "-p", strconv.Itoa(req.PID), "-o", "user="))
		if owner != effUser {
			logAudit(r, "proc_kill_denied", strconv.Itoa(req.PID), "owner="+owner)
			writeErr(w, http.StatusForbidden, "cannot terminate another user's process")
			return
		}
	}
	if req.PID == 1 {
		writeErr(w, http.StatusBadRequest, "cannot terminate PID 1")
		return
	}
	sig := "-TERM"
	if strings.ToUpper(req.Signal) == "KILL" || req.Signal == "9" {
		sig = "-KILL"
	}
	if out, err := runPrivileged(3*time.Second, "kill", sig, strconv.Itoa(req.PID)); err != nil {
		writeErr(w, http.StatusInternalServerError, "kill failed: "+out)
		return
	}
	logAudit(r, "proc_kill", strconv.Itoa(req.PID), "signal="+sig)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func handleSystemAuthLogs(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required for system auth logs")
		return
	}
	var out string
	if _, err := exec.LookPath("journalctl"); err == nil {
		out = runReadOnlyCmd(3*time.Second, "sh", "-c", "journalctl -u ssh -u sshd -n 100 --no-pager 2>/dev/null || journalctl -n 80 --no-pager 2>/dev/null")
	}
	if strings.TrimSpace(out) == "" {
		for _, p := range []string{"/var/log/auth.log", "/var/log/secure", "/var/log/messages"} {
			if _, err := os.Stat(p); err == nil {
				out = runReadOnlyCmd(2*time.Second, "tail", "-n", "100", p)
				if out != "" {
					break
				}
			}
		}
	}
	if strings.TrimSpace(out) == "" {
		out = "(No system auth logs found on this host)"
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	writeJSON(w, http.StatusOK, map[string]any{"lines": lines})
}

func handleZip(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	src, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	absRoot, _ := filepath.Abs(workspaceRoot)
	if src == absRoot {
		writeErr(w, http.StatusBadRequest, "cannot zip root directory")
		return
	}
	if _, err := os.Stat(src); err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}

	zipPath := src + ".zip"
	zf, err := os.OpenFile(zipPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	zw := zip.NewWriter(zf)

	baseParent := filepath.Dir(src)
	var totalBytes int64
	const maxZipBytes int64 = 128 * 1024 * 1024

	walkErr := filepath.Walk(src, func(p string, info os.FileInfo, werr error) error {
		if werr != nil {
			return werr
		}
		rel, err := filepath.Rel(baseParent, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		hdr.Name = rel
		if info.IsDir() {
			hdr.Name += "/"
			_, err := zw.CreateHeader(hdr)
			return err
		}
		hdr.Method = zip.Deflate
		totalBytes += info.Size()
		if totalBytes > maxZipBytes {
			return fmt.Errorf("archive size limit (128 MB) exceeded")
		}
		wtr, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(wtr, f)
		_ = f.Close()
		return copyErr
	})

	_ = zw.Close()
	_ = zf.Close()
	if walkErr != nil {
		_ = os.Remove(zipPath)
		writeErr(w, http.StatusInternalServerError, walkErr.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "zip": filepath.Base(zipPath)})
}

func handleUnzip(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	src, err := safePathForReq(r, req.Path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	zr, err := zip.OpenReader(src)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	defer zr.Close()

	destDir := filepath.Dir(src)
	absDest, _ := filepath.Abs(destDir)
	destPrefix := absDest
	if !strings.HasSuffix(destPrefix, string(filepath.Separator)) {
		destPrefix += string(filepath.Separator)
	}
	var totalBytes int64
	const maxUnzipBytes int64 = 128 * 1024 * 1024
	extracted := 0

	for _, f := range zr.File {
		outPath := filepath.Join(absDest, f.Name)
		absOut, err := filepath.Abs(outPath)
		if err != nil || (absOut != absDest && !strings.HasPrefix(absOut, destPrefix)) {
			writeErr(w, http.StatusBadRequest, "illegal file path in zip (Zip-Slip blocked)")
			return
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(absOut, 0755); err != nil {
				writeErr(w, http.StatusInternalServerError, err.Error())
				return
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(absOut), 0755); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		rc, err := f.Open()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		mode := f.Mode()
		if mode == 0 {
			mode = 0644
		}
		outFile, err := os.OpenFile(absOut, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
		if err != nil {
			_ = rc.Close()
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		n, copyErr := io.Copy(outFile, io.LimitReader(rc, maxUnzipBytes-totalBytes+1))
		_ = outFile.Close()
		_ = rc.Close()
		totalBytes += n
		if totalBytes > maxUnzipBytes {
			writeErr(w, http.StatusBadRequest, "unzip size limit (128 MB) exceeded")
			return
		}
		if copyErr != nil {
			writeErr(w, http.StatusInternalServerError, copyErr.Error())
			return
		}
		extracted++
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "extracted": extracted})
}

func handleUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid multipart form")
		return
	}
	dirRel := r.FormValue("dir")
	targetDir, err := safePathForReq(r, dirRel)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	files := r.MultipartForm.File["file"]
	if len(files) == 0 {
		writeErr(w, http.StatusBadRequest, "no file provided")
		return
	}
	uploaded := 0
	for _, fh := range files {
		src, err := fh.Open()
		if err != nil {
			continue
		}
		cleanName := filepath.Base(fh.Filename)
		if cleanName == "" || cleanName == "." || cleanName == ".." {
			_ = src.Close()
			continue
		}
		dstPath := filepath.Join(targetDir, cleanName)
		dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
		if err != nil {
			_ = src.Close()
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		_, copyErr := io.Copy(dst, io.LimitReader(src, 2<<30))
		_ = dst.Close()
		_ = src.Close()
		if copyErr != nil {
			writeErr(w, http.StatusInternalServerError, copyErr.Error())
			return
		}
		uploaded++
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "uploaded": uploaded})
}

func handleFile(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	target, err := safePathForReq(r, rel)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := os.Stat(target)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	if info.IsDir() {
		writeErr(w, http.StatusBadRequest, "path is a directory")
		return
	}
	f, err := os.Open(target)
	if err != nil {
		if os.IsPermission(err) && os.Geteuid() != 0 {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, "sudo", "-n", "cat", target)
			data, serr := cmd.Output()
			if serr == nil {
				w.Header().Set("Cache-Control", "no-store")
				w.Header().Set("X-File-Mode", fmt.Sprintf("%04o", info.Mode().Perm()))
				w.Header().Set("X-File-Size", strconv.Itoa(len(data)))
				http.ServeContent(w, r, info.Name(), info.ModTime(), bytes.NewReader(data))
				return
			}
		}
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer f.Close()

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-File-Mode", fmt.Sprintf("%04o", info.Mode().Perm()))
	w.Header().Set("X-File-Size", strconv.FormatInt(info.Size(), 10))
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func handleInfo(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	target, err := safePathForReq(r, rel)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := os.Stat(target)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}

	dirCount := 0
	fileCount := 0
	var totalSize int64
	if info.IsDir() {
		if entries, err := os.ReadDir(target); err == nil {
			for _, e := range entries {
				if e.IsDir() {
					dirCount++
				} else {
					fileCount++
					if fi, err := e.Info(); err == nil {
						totalSize += fi.Size()
					}
				}
			}
		}
	} else {
		totalSize = info.Size()
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"name":      info.Name(),
		"path":      filepath.ToSlash(filepath.Clean("/" + rel)),
		"isDir":     info.IsDir(),
		"modeOctal": fmt.Sprintf("%03o", info.Mode().Perm()),
		"size":      info.Size(),
		"dirCount":  dirCount,
		"fileCount": fileCount,
		"totalSize": totalSize,
		"modTime":   info.ModTime().Unix(),
	})
}

func handleSysInfo(w http.ResponseWriter, r *http.Request) {
	hostname, _ := os.Hostname()
	effUser := resolveEffectiveUser(r)
	distro := runtime.GOOS
	if data, err := os.ReadFile("/etc/os-release"); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(line, "PRETTY_NAME=") {
				distro = strings.Trim(strings.TrimPrefix(line, "PRETTY_NAME="), "\"")
				break
			}
		}
	}
	writeJSON(w, http.StatusOK, SysInfo{
		Hostname:    hostname,
		User:        effUser,
		OS:          runtime.GOOS,
		Arch:        runtime.GOARCH,
		Distro:      distro,
		Root:        resolveUserRoot(r),
		IsSuperUser: isEffectiveSuperUser(r),
		Groups:      getUserGroups(effUser),
		AllowedDirs: getUserAllowedGroupDirs(effUser),
	})
}

func parseProcNetTCP(path string, proto string) []ListeningPort {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var out []ListeningPort
	lines := strings.Split(string(data), "\n")
	for _, line := range lines[1:] {
		fields := strings.Fields(line)
		if len(fields) < 4 || fields[3] != "0A" { // 0A = TCP_LISTEN
			continue
		}
		parts := strings.Split(fields[1], ":")
		if len(parts) != 2 {
			continue
		}
		portVal, err := strconv.ParseInt(parts[1], 16, 32)
		if err != nil || portVal <= 0 {
			continue
		}
		addr := "127.0.0.1"
		if rawIP, err := hex.DecodeString(parts[0]); err == nil && len(rawIP) == 4 {
			addr = fmt.Sprintf("%d.%d.%d.%d", rawIP[3], rawIP[2], rawIP[1], rawIP[0])
		} else if len(parts[0]) == 32 {
			addr = "::"
		}
		out = append(out, ListeningPort{Port: int(portVal), Addr: addr, Proto: proto})
	}
	return out
}

func handlePorts(w http.ResponseWriter, r *http.Request) {
	seen := map[int]bool{}
	var ports []ListeningPort
	for _, p := range append(parseProcNetTCP("/proc/net/tcp", "tcp"), parseProcNetTCP("/proc/net/tcp6", "tcp6")...) {
		if !seen[p.Port] {
			seen[p.Port] = true
			ports = append(ports, p)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ports": ports})
}

func handleStartDemo(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	demoMu.Lock()
	defer demoMu.Unlock()
	if !demoStarted {
		demoStarted = true
		go func() {
			demoMux := http.NewServeMux()
			demoMux.HandleFunc("/", func(dw http.ResponseWriter, dr *http.Request) {
				dw.Header().Set("Content-Type", "text/html; charset=utf-8")
				_, _ = fmt.Fprintf(dw, `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Localhost:8000 Demo</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 28px; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; max-width: 560px; }
  .badge { display: inline-block; background: #10b98122; color: #34d399; border: 1px solid #34d39955; padding: 3px 10px; border-radius: 999px; font-size: 12px; }
  code { background: #0f172a; padding: 2px 6px; border-radius: 4px; color: #38bdf8; }
</style></head>
<body>
  <div class="card">
    <span class="badge">● 127.0.0.1:8000 (Sadece Yerel)</span>
    <h2>Merhaba! Bu servis dışarıya kapalı 🚀</h2>
    <p>Bu sayfa Docker container içinde yalnızca <code>127.0.0.1:8000</code> adresinde çalışıyor.</p>
    <p>WasmOS Reverse Proxy üzerinden doğrudan iç tarayıcınızda görüntülüyorsunuz.</p>
    <p>İstek yolu: <code>%s</code></p>
  </div>
</body></html>`, dr.URL.Path)
			})
			log.Printf("Demo local service listening on 127.0.0.1:8000")
			_ = http.ListenAndServe("127.0.0.1:8000", demoMux)
		}()
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "port": 8000})
}

func matchAllowedHostPattern(host, pattern string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	a := strings.ToLower(strings.TrimSpace(pattern))
	if h == "" || a == "" {
		return false
	}
	a = strings.TrimPrefix(a, "https://")
	a = strings.TrimPrefix(a, "http://")
	if idx := strings.IndexAny(a, "/:"); idx != -1 {
		a = a[:idx]
	}
	a = strings.TrimSpace(a)
	if a == "*" {
		return true
	}
	if strings.HasPrefix(a, "*.") {
		base := a[2:]
		return h == base || strings.HasSuffix(h, "."+base)
	}
	return h == a
}

func isExternalHostAllowed(r *http.Request, host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" {
		return false
	}
	var allowedList []string

	// Check SQLite preferences first
	storageMu.Lock()
	if db, err := openStorageDB(r, resolveEffectiveUser(r)); err == nil {
		st := readSQLiteState(db)
		_ = db.Close()
		var prefs struct {
			AllowedHosts []string `json:"allowedHosts"`
		}
		if json.Unmarshal(st.Preferences, &prefs) == nil {
			allowedList = append(allowedList, prefs.AllowedHosts...)
		}
	}
	storageMu.Unlock()

	// Fallback / merge with legacy profile JSON
	profileMu.Lock()
	raw, err := os.ReadFile(profileFilePath)
	profileMu.Unlock()
	if err == nil {
		var doc struct {
			Preferences struct {
				AllowedHosts []string `json:"allowedHosts"`
			} `json:"preferences"`
		}
		if json.Unmarshal(raw, &doc) == nil {
			allowedList = append(allowedList, doc.Preferences.AllowedHosts...)
		}
	}

	for _, allowed := range allowedList {
		if matchAllowedHostPattern(h, allowed) {
			return true
		}
	}
	return false
}

func handleProxyExternal(w http.ResponseWriter, r *http.Request) {
	rawURL := strings.TrimSpace(r.URL.Query().Get("url"))
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		writeErr(w, http.StatusBadRequest, "invalid external url")
		return
	}
	if !isExternalHostAllowed(r, u.Hostname()) {
		writeErr(w, http.StatusForbidden, "domain not in Control Panel allowlist")
		return
	}
	client := &http.Client{Timeout: 15 * time.Second}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, u.String(), nil)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (WasmOS Internal Browser)")
	resp, err := client.Do(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()

	ct := resp.Header.Get("Content-Type")
	if ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Content-Security-Policy", "frame-ancestors 'self' http://localhost:* http://127.0.0.1:*;")
	if strings.Contains(strings.ToLower(ct), "text/html") {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
		html := string(body)
		baseTag := fmt.Sprintf(`<base href="%s://%s/">`, u.Scheme, u.Host)
		if idx := strings.Index(strings.ToLower(html), "<head>"); idx != -1 {
			html = html[:idx+6] + baseTag + html[idx+6:]
		} else {
			html = baseTag + html
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write([]byte(html))
		return
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, io.LimitReader(resp.Body, 16*1024*1024))
}

func handleProxy(w http.ResponseWriter, r *http.Request) {
	// Path format: /proxy/<port>/...
	trimmed := strings.TrimPrefix(r.URL.Path, "/proxy/")
	parts := strings.SplitN(trimmed, "/", 2)
	port, err := strconv.Atoi(parts[0])
	if err != nil || port < 1 || port > 65535 || port == 17420 || port == 18080 || port == 22 {
		writeErr(w, http.StatusBadRequest, "invalid or restricted target port")
		return
	}
	subPath := "/"
	if len(parts) == 2 {
		subPath = "/" + parts[1]
	}

	targetURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", port))
	proxy := httputil.NewSingleHostReverseProxy(targetURL)
	origDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		origDirector(req)
		req.URL.Path = subPath
		req.Host = targetURL.Host
		req.Header.Del("Accept-Encoding")
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		// Rewrite redirects to stay inside /proxy/<port>/
		if loc := resp.Header.Get("Location"); loc != "" {
			if strings.HasPrefix(loc, "/") && !strings.HasPrefix(loc, "//") {
				resp.Header.Set("Location", fmt.Sprintf("/proxy/%d%s", port, loc))
			} else if u, err := url.Parse(loc); err == nil && u.IsAbs() {
				host := u.Hostname()
				if host != "127.0.0.1" && host != "localhost" {
					return fmt.Errorf("blocked external redirect to %s", host)
				}
				if u.Port() == strconv.Itoa(port) {
					resp.Header.Set("Location", fmt.Sprintf("/proxy/%d%s", port, u.RequestURI()))
				} else {
					return fmt.Errorf("blocked cross-port redirect")
				}
			}
		}
		// Allow local WasmOS origins (e.g. localhost:17420 framing localhost:9090/proxy/3040)
		resp.Header.Del("X-Frame-Options")
		resp.Header.Set("Content-Security-Policy", "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'self' http://localhost:* http://127.0.0.1:*;")
		resp.Header.Set("X-Content-Type-Options", "nosniff")

		ct := strings.ToLower(resp.Header.Get("Content-Type"))
		if strings.Contains(ct, "text/html") && resp.Body != nil {
			raw, rerr := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
			_ = resp.Body.Close()
			if rerr == nil {
				prefix := fmt.Sprintf("/proxy/%d", port)
				html := string(raw)
				// Rewrite root-relative src="/...", href="/...", action="/..." (skip //)
				for _, attr := range []string{`src="/`, `href="/`, `action="/`} {
					ch := attr[:len(attr)-1] // e.g. src="
					html = strings.ReplaceAll(html, attr, ch+prefix+"/")
					html = strings.ReplaceAll(html, ch+prefix+"//", ch+"//")
					html = strings.ReplaceAll(html, ch+prefix+prefix+"/", ch+prefix+"/")
				}
				shim := fmt.Sprintf(`<base href="%s/"><script>(function(){var p="%s";var of=window.fetch;if(of){window.fetch=function(u,o){if(typeof u==="string"&&u.startsWith("/")&&!u.startsWith("//")&&!u.startsWith(p+"/")){u=p+u;}return of.call(this,u,o);};}var ox=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){if(typeof u==="string"&&u.startsWith("/")&&!u.startsWith("//")&&!u.startsWith(p+"/")){arguments[1]=p+u;}return ox.apply(this,arguments);};})();</script>`, prefix, prefix)
				if idx := strings.Index(strings.ToLower(html), "<head>"); idx != -1 {
					html = html[:idx+6] + shim + html[idx+6:]
				} else {
					html = shim + html
				}
				resp.Body = io.NopCloser(strings.NewReader(html))
				resp.ContentLength = int64(len(html))
				resp.Header.Set("Content-Length", strconv.Itoa(len(html)))
			}
		}
		return nil
	}
	proxy.ErrorHandler = func(pw http.ResponseWriter, pr *http.Request, perr error) {
		pw.Header().Set("Content-Type", "text/html; charset=utf-8")
		pw.WriteHeader(http.StatusBadGateway)
		_, _ = fmt.Fprintf(pw, `<body style="font-family:system-ui;background:#0d1117;color:#e6edf3;padding:24px;">
			<h3>127.0.0.1:%d bağlanılamadı / engellendi</h3>
			<p style="color:#8b949e;"><code>%s</code></p>
		</body>`, port, perr.Error())
	}
	proxy.ServeHTTP(w, r)
}

// ============================================================
// Terminal Execution & Autocomplete
// ============================================================
func execInWorkspace(r *http.Request, cwdRel string, command string) (stdout string, stderr string, exitCode int, newCwd string) {
	if blocked, reason := checkDangerousCommandForReq(r, command); blocked {
		logAudit(r, "term_blocked", cwdRel, reason+": "+command)
		return "", "[WasmOS Güvenlik Engeli] " + reason, 126, cwdRel
	}
	dir, err := safePathForReq(r, cwdRel)
	if err != nil {
		dir = resolveUserRoot(r)
	}
	if _, err := os.Stat(dir); err != nil {
		dir = workspaceRoot
	}

	shell := "/bin/zsh"
	if _, err := os.Stat(shell); err != nil {
		shell = "/bin/sh"
	}

	// Wrap command to capture final pwd via a unique marker
	marker := "__WASMOS_PWD_MARKER__"
	wrapped := fmt.Sprintf("%s\n__ec=$?\necho \"\"\necho \"%s$(pwd)\"\nexit $__ec", command, marker)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, shell, "-c", wrapped)
	cmd.Dir = dir
	homeEnv := "/root"
	if r != nil {
		effUser := resolveEffectiveUser(r)
		if info, ok := lookupUserInfo(effUser); ok {
			if info.Home != "" {
				homeEnv = info.Home
			}
			if os.Geteuid() == 0 && !isEffectiveSuperUser(r) {
				cmd.SysProcAttr = &syscall.SysProcAttr{
					Credential: &syscall.Credential{
						Uid: uint32(info.UID),
						Gid: uint32(info.GID),
					},
				}
			}
		}
	}
	cmd.Env = append(os.Environ(), "TERM=xterm-256color", "HOME="+homeEnv)

	var outBuf, errBuf bytes.Buffer
	cmd.Stdout = &outBuf
	cmd.Stderr = &errBuf

	err = cmd.Run()
	exitCode = 0
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = 1
		}
	}

	rawOut := outBuf.String()
	newCwd = cwdRel
	if idx := strings.LastIndex(rawOut, marker); idx != -1 {
		after := strings.TrimSpace(rawOut[idx+len(marker):])
		rawOut = strings.TrimRight(rawOut[:idx], "\r\n")
		if rel, rerr := filepath.Rel(workspaceRoot, after); rerr == nil {
			slashed := filepath.ToSlash(rel)
			if slashed == "." {
				newCwd = "/"
			} else if !strings.HasPrefix(slashed, "..") {
				newCwd = "/" + slashed
			}
		}
	}
	return rawOut, errBuf.String(), exitCode, newCwd
}

var dangerousCmdPatterns = []struct {
	re     *regexp.Regexp
	reason string
}{
	{regexp.MustCompile(`(?i)\brm\b[^\n;|&]*--no-preserve-root`), "rm --no-preserve-root engellendi"},
	{regexp.MustCompile(`(?i)\brm\b(\s+-[a-z-]+)+\s+(/(\*|\s|$)|/(etc|bin|sbin|usr|lib|lib64|boot|dev|proc|sys|var|home|root|app|srv)/?\*?(\s|$)|~/?\*?(\s|$)|\$HOME/?\*?(\s|$))`), "Kök veya kritik sistem dizinlerini silme (rm -rf) engellendi"},
	{regexp.MustCompile(`(?i)\bfind\b\s+(/|/(etc|bin|sbin|usr|lib|lib64|boot|dev|proc|sys|var|home|root)\b)(\s+[^\n;|&]*)?-delete\b`), "Sistem dizinlerinde find -delete engellendi"},
	{regexp.MustCompile(`(?i)\b(mkfs(\.[a-z0-9]+)?|wipefs|fdisk|parted|shred)\b`), "Disk/bölüm formatlama veya kalıcı silme komutu engellendi"},
	{regexp.MustCompile(`(?i)\bdd\b[^\n;|&]*\bof=/dev/(sd|hd|nvme|vd|xvd|mmcblk)`), "Doğrudan disk aygıtına yazma (dd of=/dev/...) engellendi"},
	{regexp.MustCompile(`(?i)>\s*/dev/(sd|hd|nvme|vd|xvd|mmcblk)`), "Doğrudan disk aygıtına yönlendirme (> /dev/...) engellendi"},
	{regexp.MustCompile(`:\(\)\s*\{[^}]*:\s*\|\s*:[^}]*\}`), "Fork bomb komutu engellendi"},
	{regexp.MustCompile(`(?i)\b(chmod|chown)\b\s+[^\n;|&]*\s+(/(\*|\s|$)|/(etc|bin|sbin|usr|lib|lib64|boot|dev|proc|sys|var|home|root)/?(\s|$))`), "Kök veya sistem dizinlerinde izin/sahiplik değiştirme engellendi"},
	{regexp.MustCompile(`(?i)\b(shutdown|poweroff|halt|reboot)\b`), "Sistem kapatma / yeniden başlatma komutu terminalden engellendi"},
}

func normalizeCmdForGuard(cmd string) string {
	s := strings.TrimSpace(cmd)
	s = strings.ReplaceAll(s, `\`, "")
	s = strings.ReplaceAll(s, `"`, "")
	s = strings.ReplaceAll(s, `'`, "")
	s = regexp.MustCompile(`(?i)(/usr)?/s?bin/(rm|chmod|chown|mkfs|dd|shutdown|reboot|halt|poweroff)\b`).ReplaceAllString(s, "$2")
	s = regexp.MustCompile(`(?i)\bcommand\s+(rm|chmod|chown)\b`).ReplaceAllString(s, "$1")
	return s
}

func getTermAllowlist(r *http.Request) []string {
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(r, currentProcessUser())
	if err != nil {
		return []string{}
	}
	defer db.Close()
	raw := getKV(db, "term_allowlist")
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var list []string
	if json.Unmarshal([]byte(raw), &list) != nil {
		return []string{}
	}
	return list
}

func saveTermAllowlist(r *http.Request, list []string) error {
	b, err := json.Marshal(list)
	if err != nil {
		return err
	}
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(r, currentProcessUser())
	if err != nil {
		return err
	}
	defer db.Close()
	return setKV(db, "term_allowlist", string(b))
}

func isCommandInAllowlist(cmd string, allowlist []string) bool {
	c := strings.ToLower(strings.TrimSpace(cmd))
	if c == "" {
		return false
	}
	for _, item := range allowlist {
		p := strings.ToLower(strings.TrimSpace(item))
		if p == "" {
			continue
		}
		if c == p || strings.HasPrefix(c, p+" ") || (strings.HasSuffix(p, "/") && strings.HasPrefix(c, p)) || strings.HasPrefix(c, p+"/") {
			return true
		}
	}
	return false
}

func checkDangerousCommandForReq(r *http.Request, cmd string) (bool, string) {
	trimmed := strings.TrimSpace(cmd)
	if trimmed == "" {
		return false, ""
	}
	norm := normalizeCmdForGuard(trimmed)
	if r != nil && isEffectiveSuperUser(r) && (isCommandInAllowlist(trimmed, getTermAllowlist(r)) || isCommandInAllowlist(norm, getTermAllowlist(r))) {
		return false, ""
	}
	for _, p := range dangerousCmdPatterns {
		if p.re.MatchString(trimmed) || p.re.MatchString(norm) {
			return true, p.reason
		}
	}
	return false, ""
}

func checkDangerousCommand(cmd string) (bool, string) {
	return checkDangerousCommandForReq(nil, cmd)
}

func handleTermAllowlist(w http.ResponseWriter, r *http.Request) {
	isSuper := isEffectiveSuperUser(r)
	switch r.Method {
	case http.MethodGet:
		list := getTermAllowlist(r)
		if !isSuper {
			list = []string{}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"allowlist":   list,
			"isSuperUser": isSuper,
		})
	case http.MethodPost:
		if !isSuper {
			writeErr(w, http.StatusForbidden, "superuser (root/sudo) privileges required")
			return
		}
		var req struct {
			Action  string `json:"action"` // add | remove
			Pattern string `json:"pattern"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 16*1024)).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		pat := strings.TrimSpace(req.Pattern)
		if pat == "" || len(pat) > 200 {
			writeErr(w, http.StatusBadRequest, "invalid command pattern (1-200 chars)")
			return
		}
		list := getTermAllowlist(r)
		if req.Action == "remove" {
			next := make([]string, 0, len(list))
			for _, item := range list {
				if !strings.EqualFold(strings.TrimSpace(item), pat) {
					next = append(next, item)
				}
			}
			if err := saveTermAllowlist(r, next); err != nil {
				writeErr(w, http.StatusInternalServerError, err.Error())
				return
			}
			logAudit(r, "term_allowlist_remove", pat, "")
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "allowlist": next})
			return
		}
		exists := false
		for _, item := range list {
			if strings.EqualFold(strings.TrimSpace(item), pat) {
				exists = true
				break
			}
		}
		if !exists {
			list = append(list, pat)
		}
		if err := saveTermAllowlist(r, list); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		logAudit(r, "term_allowlist_add", pat, "")
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "allowlist": list})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
	}
}

func handleTermExec(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Cwd     string `json:"cwd"`
		Command string `json:"command"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if blocked, reason := checkDangerousCommandForReq(r, req.Command); blocked {
		logAudit(r, "term_blocked", req.Cwd, reason+": "+req.Command)
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":    reason,
			"stdout":   "",
			"stderr":   "[WasmOS Güvenlik Engeli] " + reason,
			"exitCode": 126,
			"cwd":      req.Cwd,
		})
		return
	}
	stdout, stderr, code, newCwd := execInWorkspace(r, req.Cwd, req.Command)
	logAudit(r, "term_exec", newCwd, req.Command)
	writeJSON(w, http.StatusOK, map[string]any{
		"stdout":   stdout,
		"stderr":   stderr,
		"exitCode": code,
		"cwd":      newCwd,
	})
}

func handleTermComplete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Cwd    string `json:"cwd"`
		Prefix string `json:"prefix"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	dir, err := safePath(req.Cwd)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"matches": []string{}})
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"matches": []string{}})
		return
	}
	var matches []string
	for _, e := range entries {
		name := e.Name()
		if req.Prefix == "" || strings.HasPrefix(name, req.Prefix) {
			if e.IsDir() {
				name += "/"
			}
			matches = append(matches, name)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"matches": matches})
}

var termUpgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

func handleTermWS(w http.ResponseWriter, r *http.Request) {
	conn, err := termUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	cwdRel := r.URL.Query().Get("cwd")
	if cwdRel == "" {
		cwdRel = "/"
	}
	dir, err := safePathForReq(r, cwdRel)
	if err != nil {
		dir = resolveUserRoot(r)
	}
	if _, err := os.Stat(dir); err != nil {
		dir = workspaceRoot
	}

	shell := "/bin/zsh"
	ps1 := "%~ ➜ "
	if _, err := os.Stat(shell); err != nil {
		if _, berr := os.Stat("/bin/bash"); berr == nil {
			shell = "/bin/bash"
			ps1 = `\[\e[36m\]\w\[\e[0m\] \[\e[32m\]➜\[\e[0m\] `
		} else {
			shell = "/bin/sh"
			ps1 = "$ "
		}
	}
	homeDir := "/root"
	if os.Geteuid() != 0 {
		if u, uerr := user.Current(); uerr == nil && u.HomeDir != "" {
			homeDir = u.HomeDir
		} else if h := os.Getenv("HOME"); h != "" {
			homeDir = h
		}
	}
	effUser := resolveEffectiveUser(r)
	if uq := strings.TrimSpace(r.URL.Query().Get("user")); uq != "" && validLinuxUserRe.MatchString(uq) && isProcessSuperUser() {
		effUser = uq
	}
	if effUser != currentProcessUser() && isProcessSuperUser() {
		if info, ok := lookupUserInfo(effUser); ok && info.Home != "" {
			if dir == workspaceRoot {
				dir = info.Home
			}
		}
	}
	var cmd *exec.Cmd
	if effUser != currentProcessUser() && isProcessSuperUser() {
		if os.Geteuid() == 0 {
			cmd = exec.Command("su", "-", effUser)
		} else {
			cmd = exec.Command("sudo", "-n", "-u", effUser, "-i")
		}
	} else {
		cmd = exec.Command(shell)
		cmd.Dir = dir
	}
	cmd.Env = append(os.Environ(),
		"TERM=xterm-256color",
		"HOME="+homeDir,
		"PROMPT=%F{cyan}%~%f %F{green}➜%f ",
		"PS1="+ps1,
	)

	ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: 80, Rows: 24})
	if err != nil {
		_ = conn.WriteMessage(websocket.TextMessage, []byte("\r\nPTY start error: "+err.Error()+"\r\n"))
		return
	}
	defer func() {
		_ = ptmx.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_, _ = cmd.Process.Wait()
		}
	}()

	var wsMu sync.Mutex
	done := make(chan struct{})

	// PTY -> WebSocket
	go func() {
		defer close(done)
		buf := make([]byte, 4096)
		for {
			n, rerr := ptmx.Read(buf)
			if n > 0 {
				wsMu.Lock()
				werr := conn.WriteMessage(websocket.BinaryMessage, buf[:n])
				wsMu.Unlock()
				if werr != nil {
					return
				}
			}
			if rerr != nil {
				return
			}
		}
	}()

	// WebSocket -> PTY (with line-buffer safety check for destructive commands)
	var lineBuf []byte
	for {
		msgType, data, rerr := conn.ReadMessage()
		if rerr != nil {
			break
		}
		if msgType == websocket.TextMessage && len(data) > 0 && data[0] == '{' {
			var ctrl struct {
				Type string `json:"type"`
				Cols uint16 `json:"cols"`
				Rows uint16 `json:"rows"`
			}
			if json.Unmarshal(data, &ctrl) == nil && ctrl.Type == "resize" && ctrl.Cols > 0 && ctrl.Rows > 0 {
				_ = pty.Setsize(ptmx, &pty.Winsize{Cols: ctrl.Cols, Rows: ctrl.Rows})
				continue
			}
		}

		// Inspect typed characters before forwarding Enter to PTY
		blocked := false
		blockReason := ""
		for _, b := range data {
			switch b {
			case '\r', '\n':
				cmdStr := string(lineBuf)
				if blk, rsn := checkDangerousCommandForReq(r, cmdStr); blk {
					blocked = true
					blockReason = rsn
					logAudit(r, "term_blocked", "", rsn+": "+cmdStr)
				}
				lineBuf = nil
			case 0x03, 0x15: // Ctrl+C, Ctrl+U
				lineBuf = nil
			case 0x7f, 0x08: // Backspace
				if len(lineBuf) > 0 {
					lineBuf = lineBuf[:len(lineBuf)-1]
				}
			default:
				if b >= 0x20 && b < 0x7f && len(lineBuf) < 4096 {
					lineBuf = append(lineBuf, b)
				}
			}
		}
		if blocked {
			// Clear current shell line (Ctrl+U), print warning, and issue clean newline
			_, _ = ptmx.Write([]byte{0x15})
			wsMu.Lock()
			_ = conn.WriteMessage(websocket.BinaryMessage, []byte("\r\n\x1b[1;31m[WasmOS Güvenlik Engeli] "+blockReason+"\x1b[0m\r\n"))
			wsMu.Unlock()
			_, _ = ptmx.Write([]byte{'\r'})
			continue
		}

		if _, werr := ptmx.Write(data); werr != nil {
			break
		}
	}
	<-done
}

// ============================================================
// MCP (Model Context Protocol) JSON-RPC 2.0 Server (/mcp)
// ============================================================
type mcpRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

func mcpResult(w http.ResponseWriter, id any, result any) {
	writeJSON(w, http.StatusOK, map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"result":  result,
	})
}

func mcpError(w http.ResponseWriter, id any, code int, msg string) {
	writeJSON(w, http.StatusOK, map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"error":   map[string]any{"code": code, "message": msg},
	})
}

func handleMCP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required for MCP JSON-RPC")
		return
	}
	var req mcpRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		mcpError(w, nil, -32700, "Parse error")
		return
	}

	switch req.Method {
	case "initialize":
		mcpResult(w, req.ID, map[string]any{
			"protocolVersion": "2024-11-05",
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "wasmos-mcp", "version": "1.0.0"},
		})
	case "notifications/initialized":
		w.WriteHeader(http.StatusNoContent)
	case "tools/list":
		mcpResult(w, req.ID, map[string]any{"tools": getMCPToolDefinitions()})
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			mcpError(w, req.ID, -32602, "Invalid params")
			return
		}
		text, isErr := dispatchMCPToolForReq(r, params.Name, params.Arguments)
		mcpResult(w, req.ID, map[string]any{
			"content": []map[string]any{{"type": "text", "text": text}},
			"isError": isErr,
		})
	default:
		mcpError(w, req.ID, -32601, "Method not found")
	}
}

func getMCPToolDefinitions() []map[string]any {
	return []map[string]any{
			{
				"name":        "list_files",
				"description": "List files and permissions inside the WasmOS Linux workspace",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string", "description": "Directory path (default /)"}},
				},
			},
			{
				"name":        "read_file",
				"description": "Read the text content of a file in /workspace",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string"}},
					"required":   []string{"path"},
				},
			},
			{
				"name":        "write_file",
				"description": "Create or overwrite a file in /workspace",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string"}, "content": map[string]any{"type": "string"}},
					"required":   []string{"path", "content"},
				},
			},
			{
				"name":        "mkdir",
				"description": "Create a directory in /workspace",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string"}},
					"required":   []string{"path"},
				},
			},
			{
				"name":        "delete_path",
				"description": "Delete a file or directory in /workspace",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string"}},
					"required":   []string{"path"},
				},
			},
			{
				"name":        "chmod",
				"description": "Change Unix octal permissions (e.g. 0755) on a path",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string"}, "mode": map[string]any{"type": "string"}},
					"required":   []string{"path", "mode"},
				},
			},
			{
				"name":        "run_command",
				"description": "Execute a Linux shell command inside the WasmOS container",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"command": map[string]any{"type": "string"}, "cwd": map[string]any{"type": "string"}},
					"required":   []string{"command"},
				},
			},
			{
				"name":        "list_ports",
				"description": "List listening TCP ports inside the Linux host",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "find_files",
				"description": "Recursively search for files or folders by name under a path",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string"}, "q": map[string]any{"type": "string"}},
					"required":   []string{"q"},
				},
			},
			{
				"name":        "system_metrics",
				"description": "Get live CPU, RAM, Disk usage, and load average",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "system_diagnostics",
				"description": "Get top processes, systemd services, docker containers, SSH config, and disk/inodes",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "tail_logs",
				"description": "Read last N lines from a system/app log file (e.g. /var/log/auth.log, journalctl)",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"source": map[string]any{"type": "string"}, "lines": map[string]any{"type": "integer"}},
					"required":   []string{"source"},
				},
			},
			{
				"name":        "ufw_status",
				"description": "Get UFW firewall status and numbered rules",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "nginx_status",
				"description": "Get Nginx status, configured sites, domains, upstream ports, and UP/DOWN health",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "apps_list",
				"description": "List installed Linux packages (apt/apk) and available updates",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "disk_cleaner_scan",
				"description": "Scan cleanable caches/old logs and largest disk-consuming directories",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "docker_list",
				"description": "List Docker containers (id, names, image, state, status, ports) if Docker is installed and permitted",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "docker_action",
				"description": "Start, stop, restart, pause, unpause, or remove a Docker container",
				"inputSchema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"id":     map[string]any{"type": "string", "description": "Container ID or name"},
						"action": map[string]any{"type": "string", "enum": []string{"start", "stop", "restart", "pause", "unpause", "rm"}},
					},
					"required": []string{"id", "action"},
				},
			},
			{
				"name":        "docker_logs",
				"description": "Fetch recent logs of a Docker container",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"id": map[string]any{"type": "string", "description": "Container ID or name"}},
					"required":   []string{"id"},
				},
			},
			{
				"name":        "cron_list",
				"description": "List scheduled crontab jobs for the active user",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "cron_run",
				"description": "Execute a scheduled cron command immediately (subject to terminal safety guard)",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"command": map[string]any{"type": "string"}},
					"required":   []string{"command"},
				},
			},
			{
				"name":        "users_list",
				"description": "List Linux users on the server",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "groups_list",
				"description": "List Linux groups and shared group directories",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "audit_logs",
				"description": "Read recent WasmOS audit and security log entries",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "apache_status",
				"description": "Get Apache2 status, configured virtual hosts, and site health",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "apache_logs",
				"description": "Read recent Apache2 error/access logs",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "nginx_logs",
				"description": "Read recent Nginx error/access logs",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "ufw_logs",
				"description": "Read recent UFW firewall logs",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "system_auth_logs",
				"description": "Read SSH/sudo authentication logs (journalctl / auth.log, superuser only)",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "cron_save",
				"description": "Create a new scheduled cron job for the active user (subject to terminal safety guard)",
				"inputSchema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"schedule": map[string]any{"type": "string", "description": "5-field cron expression or @daily/@hourly/@reboot"},
						"command":  map[string]any{"type": "string", "description": "Command to execute"},
						"comment":  map[string]any{"type": "string", "description": "Optional comment"},
					},
					"required": []string{"schedule", "command"},
				},
			},
			{
				"name":        "proc_kill",
				"description": "Terminate a running process by PID (restricted users can only terminate their own PIDs)",
				"inputSchema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"pid":    map[string]any{"type": "integer", "description": "Process ID (> 1)"},
						"signal": map[string]any{"type": "string", "enum": []string{"TERM", "KILL"}},
					},
					"required": []string{"pid"},
				},
			},
			{
				"name":        "fail2ban_status",
				"description": "Get Fail2ban status, active jails, and currently banned IP addresses",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "fail2ban_unban",
				"description": "Unban an IP address from a Fail2ban jail (superuser only)",
				"inputSchema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"jail": map[string]any{"type": "string", "description": "Jail name (e.g. sshd)"},
						"ip":   map[string]any{"type": "string", "description": "IP address to unban"},
					},
					"required": []string{"jail", "ip"},
				},
			},
			{
				"name":        "fail2ban_logs",
				"description": "Read recent Fail2ban log entries (/var/log/fail2ban.log)",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "mail_status",
				"description": "Get Postfix/Dovecot mail server service status and active mail queue",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name": "mail_logs",
				"description": "Read recent mail server log entries (/var/log/mail.log)",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"lines": map[string]any{"type": "integer", "description": "Number of tail lines (default 60)"}},
				},
			},
			{
				"name": "k8s_pods",
				"description": "List Kubernetes cluster pods, nodes, and namespaces via kubectl",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"namespace": map[string]any{"type": "string", "description": "Namespace filter (or 'all')"}},
				},
			},
			{
				"name": "k8s_logs",
				"description": "Read logs of a Kubernetes pod",
				"inputSchema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"pod":       map[string]any{"type": "string", "description": "Pod name"},
						"namespace": map[string]any{"type": "string", "description": "Namespace (default 'default')"},
						"lines":     map[string]any{"type": "integer", "description": "Number of tail lines (default 60)"},
					},
					"required": []string{"pod"},
				},
			},
			{
				"name": "k8s_restart",
				"description": "Perform a safe Kubernetes action (delete pod or rollout restart deployment)",
				"inputSchema": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"action":    map[string]any{"type": "string", "description": "'delete_pod' or 'rollout_restart'"},
						"target":    map[string]any{"type": "string", "description": "Pod or deployment name"},
						"namespace": map[string]any{"type": "string", "description": "Namespace (default 'default')"},
					},
					"required": []string{"action", "target"},
				},
			},
			{
				"name":        "office_status",
				"description": "Get LibreOffice Docker container status (installed, running, port, docsDir)",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
			},
			{
				"name":        "git_status",
				"description": "Inspect a Git repository status, branch, changed files, and recent commits",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string", "description": "Repository path (optional)"}},
				},
			},
			{
				"name":        "git_pull",
				"description": "Pull latest changes from origin in a Git repository",
				"inputSchema": map[string]any{
					"type":       "object",
					"properties": map[string]any{"path": map[string]any{"type": "string", "description": "Repository path"}},
					"required":   []string{"path"},
				},
			},
		}
}

func dispatchMCPTool(name string, args map[string]any) (string, bool) {
	return dispatchMCPToolForReq(nil, name, args)
}

func dispatchMCPToolForReq(origReq *http.Request, name string, args map[string]any) (string, bool) {
	strArg := func(k string) string {
		if v, ok := args[k].(string); ok {
			return v
		}
		return ""
	}
	intArg := func(k string, def int) int {
		if v, ok := args[k].(float64); ok && v > 0 {
			return int(v)
		}
		if v, ok := args[k].(int); ok && v > 0 {
			return v
		}
		return def
	}
	switch name {
	case "list_files":
		p := strArg("path")
		target, err := safePath(p)
		if err != nil {
			return err.Error(), true
		}
		entries, err := os.ReadDir(target)
		if err != nil {
			return err.Error(), true
		}
		var lines []string
		for _, e := range entries {
			info, err := e.Info()
			if err != nil {
				continue
			}
			lines = append(lines, fmt.Sprintf("%s %8d %s", info.Mode().String(), info.Size(), e.Name()))
		}
		return strings.Join(lines, "\n"), false
	case "read_file":
		target, err := safePath(strArg("path"))
		if err != nil {
			return err.Error(), true
		}
		data, err := os.ReadFile(target)
		if err != nil {
			return err.Error(), true
		}
		return string(data), false
	case "write_file":
		target, err := safePath(strArg("path"))
		if err != nil {
			return err.Error(), true
		}
		if err := os.WriteFile(target, []byte(strArg("content")), 0644); err != nil {
			return err.Error(), true
		}
		return "File written successfully", false
	case "mkdir":
		target, err := safePath(strArg("path"))
		if err != nil {
			return err.Error(), true
		}
		if err := os.MkdirAll(target, 0755); err != nil {
			return err.Error(), true
		}
		return "Directory created", false
	case "delete_path":
		target, err := safePath(strArg("path"))
		if err != nil {
			return err.Error(), true
		}
		absRoot, _ := filepath.Abs(workspaceRoot)
		if target == absRoot {
			return "Cannot delete workspace root", true
		}
		if err := os.RemoveAll(target); err != nil {
			return err.Error(), true
		}
		return "Deleted", false
	case "chmod":
		target, err := safePath(strArg("path"))
		if err != nil {
			return err.Error(), true
		}
		parsed, err := strconv.ParseUint(strings.TrimSpace(strArg("mode")), 8, 32)
		if err != nil || parsed > 0777 {
			return "Invalid octal mode", true
		}
		if err := os.Chmod(target, os.FileMode(parsed)); err != nil {
			return err.Error(), true
		}
		return "Permissions updated", false
	case "run_command":
		cwd := strArg("cwd")
		if cwd == "" {
			cwd = "/"
		}
		out, errOut, code, newCwd := execInWorkspace(origReq, cwd, strArg("command"))
		res := fmt.Sprintf("cwd: %s\nexitCode: %d\nstdout:\n%s", newCwd, code, out)
		if errOut != "" {
			res += "\nstderr:\n" + errOut
		}
		return res, code != 0
	case "list_ports":
		var out []string
		for _, p := range parseProcNetTCP("/proc/net/tcp", "tcp") {
			out = append(out, fmt.Sprintf("%s:%d (%s)", p.Addr, p.Port, p.Proto))
		}
		return strings.Join(out, "\n"), false
	case "find_files":
		return callHandlerForMCPReq(origReq, handleFind, http.MethodGet, fmt.Sprintf("/api/find?path=%s&q=%s", url.QueryEscape(strArg("path")), url.QueryEscape(strArg("q"))), "")
	case "system_metrics":
		return callHandlerForMCPReq(origReq, handleMetrics, http.MethodGet, "/api/metrics", "")
	case "system_diagnostics":
		return callHandlerForMCPReq(origReq, handleDiagnostics, http.MethodGet, "/api/diagnostics", "")
	case "tail_logs":
		lines := 100
		if v, ok := args["lines"].(float64); ok && v > 0 {
			lines = int(v)
		}
		return callHandlerForMCPReq(origReq, handleLogTail, http.MethodGet, fmt.Sprintf("/api/logs/tail?source=%s&lines=%d", url.QueryEscape(strArg("source")), lines), "")
	case "ufw_status":
		return callHandlerForMCPReq(origReq, handleUfwStatus, http.MethodGet, "/api/ufw/status", "")
	case "nginx_status":
		return callHandlerForMCPReq(origReq, handleNginxStatus, http.MethodGet, "/api/nginx/status", "")
	case "apps_list":
		return callHandlerForMCPReq(origReq, handleAppsList, http.MethodGet, "/api/apps/list", "")
	case "disk_cleaner_scan":
		return callHandlerForMCPReq(origReq, handleCleanerScan, http.MethodGet, "/api/cleaner/scan", "")
	case "docker_list":
		return callHandlerForMCPReq(origReq, handleDockerList, http.MethodGet, "/api/docker/list", "")
	case "docker_action":
		b, _ := json.Marshal(map[string]any{"id": strArg("id"), "action": strArg("action")})
		return callHandlerForMCPReq(origReq, handleDockerAction, http.MethodPost, "/api/docker/action", string(b))
	case "docker_logs":
		return callHandlerForMCPReq(origReq, handleDockerLogs, http.MethodGet, fmt.Sprintf("/api/docker/logs?id=%s", url.QueryEscape(strArg("id"))), "")
	case "cron_list":
		return callHandlerForMCPReq(origReq, handleCronList, http.MethodGet, "/api/cron/list", "")
	case "cron_run":
		b, _ := json.Marshal(map[string]any{"command": strArg("command")})
		return callHandlerForMCPReq(origReq, handleCronRun, http.MethodPost, "/api/cron/run", string(b))
	case "users_list":
		return callHandlerForMCPReq(origReq, handleUsersList, http.MethodGet, "/api/users/list", "")
	case "groups_list":
		return callHandlerForMCPReq(origReq, handleGroupsList, http.MethodGet, "/api/groups/list", "")
	case "audit_logs":
		return callHandlerForMCPReq(origReq, handleAuditLogs, http.MethodGet, "/api/audit/logs", "")
	case "apache_status":
		return callHandlerForMCPReq(origReq, handleApacheStatus, http.MethodGet, "/api/apache/status", "")
	case "apache_logs":
		return callHandlerForMCPReq(origReq, handleApacheLogs, http.MethodGet, "/api/apache/logs", "")
	case "nginx_logs":
		return callHandlerForMCPReq(origReq, handleNginxLogs, http.MethodGet, "/api/nginx/logs", "")
	case "ufw_logs":
		return callHandlerForMCPReq(origReq, handleUfwLogs, http.MethodGet, "/api/ufw/logs", "")
	case "system_auth_logs":
		return callHandlerForMCPReq(origReq, handleSystemAuthLogs, http.MethodGet, "/api/logs/system-auth", "")
	case "cron_save":
		b, _ := json.Marshal(map[string]any{"schedule": strArg("schedule"), "command": strArg("command"), "comment": strArg("comment")})
		return callHandlerForMCPReq(origReq, handleCronSave, http.MethodPost, "/api/cron/save", string(b))
	case "proc_kill":
		pid := 0
		if v, ok := args["pid"].(float64); ok {
			pid = int(v)
		}
		sig := strArg("signal")
		if sig == "" {
			sig = "TERM"
		}
		b, _ := json.Marshal(map[string]any{"pid": pid, "signal": sig})
		return callHandlerForMCPReq(origReq, handleProcKill, http.MethodPost, "/api/proc/kill", string(b))
	case "fail2ban_status":
		return callHandlerForMCPReq(origReq, handleFail2banStatus, http.MethodGet, "/api/fail2ban/status", "")
	case "fail2ban_unban":
		b, _ := json.Marshal(map[string]any{"jail": strArg("jail"), "ip": strArg("ip")})
		return callHandlerForMCPReq(origReq, handleFail2banUnban, http.MethodPost, "/api/fail2ban/unban", string(b))
	case "fail2ban_logs":
		return callHandlerForMCPReq(origReq, handleFail2banLogs, http.MethodGet, "/api/fail2ban/logs", "")
	case "mail_status":
		return callHandlerForMCPReq(origReq, handleMailStatus, http.MethodGet, "/api/mail/status", "")
	case "mail_logs":
		lines := intArg("lines", 60)
		return callHandlerForMCPReq(origReq, handleMailLogs, http.MethodGet, fmt.Sprintf("/api/mail/logs?lines=%d", lines), "")
	case "k8s_pods":
		ns := strings.TrimSpace(strArg("namespace"))
		q := ""
		if ns != "" {
			q = "?namespace=" + url.QueryEscape(ns)
		}
		return callHandlerForMCPReq(origReq, handleK8sStatus, http.MethodGet, "/api/k8s/status"+q, "")
	case "k8s_logs":
		pod := strings.TrimSpace(strArg("pod"))
		ns := strings.TrimSpace(strArg("namespace"))
		if ns == "" {
			ns = "default"
		}
		lines := intArg("lines", 60)
		return callHandlerForMCPReq(origReq, handleK8sLogs, http.MethodGet, fmt.Sprintf("/api/k8s/logs?pod=%s&namespace=%s&lines=%d", url.QueryEscape(pod), url.QueryEscape(ns), lines), "")
	case "k8s_restart":
		bodyBytes, _ := json.Marshal(map[string]any{
			"action":    strArg("action"),
			"name":      strArg("target"),
			"namespace": strArg("namespace"),
		})
		return callHandlerForMCPReq(origReq, handleK8sAction, http.MethodPost, "/api/k8s/action", string(bodyBytes))
	case "office_status":
		return callHandlerForMCPReq(origReq, handleOfficeStatus, http.MethodGet, "/api/office/status", "")
	case "git_status":
		p := strArg("path")
		q := ""
		if p != "" {
			q = "?path=" + url.QueryEscape(p)
		}
		return callHandlerForMCPReq(origReq, handleGitStatus, http.MethodGet, "/api/git/status"+q, "")
	case "git_pull":
		bodyBytes, _ := json.Marshal(map[string]any{"action": "pull", "path": strArg("path")})
		return callHandlerForMCPReq(origReq, handleGitAction, http.MethodPost, "/api/git/action", string(bodyBytes))
	default:
		return "Unknown tool: " + name, true
	}
}

func callHandlerForMCPReq(origReq *http.Request, fn http.HandlerFunc, method, targetURL, bodyStr string) (string, bool) {
	rec := httptest.NewRecorder()
	var bodyReader io.Reader
	if bodyStr != "" {
		bodyReader = strings.NewReader(bodyStr)
	}
	req := httptest.NewRequest(method, targetURL, bodyReader)
	if bodyStr != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if origReq != nil {
		if u := origReq.Header.Get("X-Wasmos-User"); u != "" {
			req.Header.Set("X-Wasmos-User", u)
		}
		if db := origReq.Header.Get("X-Wasmos-DB"); db != "" {
			req.Header.Set("X-Wasmos-DB", db)
		}
	}
	fn(rec, req)
	return strings.TrimSpace(rec.Body.String()), rec.Code >= 400
}

func callHandlerForMCP(fn http.HandlerFunc, targetURL string) (string, bool) {
	return callHandlerForMCPReq(nil, fn, http.MethodGet, targetURL, "")
}

// ============================================================
// Portable Profile & Workspace Bundle (Background Infrastructure)
// ============================================================
var profileFilePath = "/app/wasmos-profile.json"
var profileMu sync.Mutex

func handleProfileState(w http.ResponseWriter, r *http.Request) {
	profileMu.Lock()
	defer profileMu.Unlock()

	switch r.Method {
	case http.MethodGet:
		data, err := os.ReadFile(profileFilePath)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"schemaVersion": 1, "empty": true})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(data)
	case http.MethodPost:
		body, err := io.ReadAll(io.LimitReader(r.Body, 2*1024*1024))
		if err != nil || !json.Valid(body) {
			writeErr(w, http.StatusBadRequest, "invalid JSON profile")
			return
		}
		if err := os.WriteFile(profileFilePath, body, 0600); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "saved"})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
	}
}

func handleBundleExport(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", "attachment; filename=\"wasmos-backup.tar.gz\"")

	gw := gzip.NewWriter(w)
	defer gw.Close()
	tw := tar.NewWriter(gw)
	defer tw.Close()

	// 1. Include profile.json if present
	profileMu.Lock()
	if pdata, err := os.ReadFile(profileFilePath); err == nil {
		_ = tw.WriteHeader(&tar.Header{
			Name: "profile.json",
			Mode: 0600,
			Size: int64(len(pdata)),
		})
		_, _ = tw.Write(pdata)
	}
	profileMu.Unlock()

	// 2. Walk /workspace and preserve permissions
	_ = filepath.Walk(workspaceRoot, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		rel, err := filepath.Rel(workspaceRoot, path)
		if err != nil || rel == "." {
			return nil
		}
		tarName := "workspace/" + filepath.ToSlash(rel)
		hdr, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return nil
		}
		hdr.Name = tarName
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if !info.IsDir() {
			f, err := os.Open(path)
			if err != nil {
				return nil
			}
			_, _ = io.Copy(tw, f)
			_ = f.Close()
		}
		return nil
	})
}

func handleBundleImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	gr, err := gzip.NewReader(io.LimitReader(r.Body, 64*1024*1024))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid gzip stream")
		return
	}
	defer gr.Close()
	tr := tar.NewReader(gr)

	restoredFiles := 0
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, "corrupt tar archive")
			return
		}
		cleanName := filepath.ToSlash(filepath.Clean("/" + hdr.Name))
		if cleanName == "/profile.json" {
			pdata, err := io.ReadAll(io.LimitReader(tr, 2*1024*1024))
			if err == nil && json.Valid(pdata) {
				profileMu.Lock()
				_ = os.WriteFile(profileFilePath, pdata, 0600)
				profileMu.Unlock()
			}
			continue
		}
		if !strings.HasPrefix(cleanName, "/workspace/") {
			continue
		}
		rel := strings.TrimPrefix(cleanName, "/workspace/")
		target, err := safePathForReq(r, rel)
		if err != nil {
			continue
		}
		if hdr.Typeflag == tar.TypeDir {
			_ = os.MkdirAll(target, os.FileMode(hdr.Mode)&0777)
		} else if hdr.Typeflag == tar.TypeReg {
			_ = os.MkdirAll(filepath.Dir(target), 0755)
			f, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, os.FileMode(hdr.Mode)&0777)
			if err != nil {
				continue
			}
			_, _ = io.Copy(f, io.LimitReader(tr, 16*1024*1024))
			_ = f.Close()
			_ = os.Chmod(target, os.FileMode(hdr.Mode)&0777)
			restoredFiles++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "imported", "restoredFiles": restoredFiles})
}

func seedWorkspace() {
	_ = os.MkdirAll(filepath.Join(workspaceRoot, "docs"), 0755)
	_ = os.MkdirAll(filepath.Join(workspaceRoot, "scripts"), 0755)
	_ = os.MkdirAll(filepath.Join(workspaceRoot, "samples"), 0755)

	readme := filepath.Join(workspaceRoot, "README.txt")
	if _, err := os.Stat(readme); os.IsNotExist(err) {
		_ = os.WriteFile(readme, []byte("Merhaba! Bu dosya Docker Linux container icinde yasiyor.\nTarayicidaki Rust/Wasm motoru bu dosyanin SHA-256 ozetini, hex dokumunu ve istatistiklerini hesapliyor.\n"), 0644)
	}
	script := filepath.Join(workspaceRoot, "scripts", "hello.sh")
	if _, err := os.Stat(script); os.IsNotExist(err) {
		_ = os.WriteFile(script, []byte("#!/bin/sh\necho \"Hello from Alpine Linux Container!\"\nuname -a\n"), 0755)
	}
	binSample := filepath.Join(workspaceRoot, "samples", "magic.bin")
	if _, err := os.Stat(binSample); os.IsNotExist(err) {
		// Fake PNG header + binary bytes for testing Wasm Hex Dump & magic-byte detection
		_ = os.WriteFile(binSample, []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 'I', 'H', 'D', 'R', 0xDE, 0xAD, 0xBE, 0xEF, 'W', 'A', 'S', 'M'}, 0640)
	}
}

// ============================================================
// UFW Firewall Management
// ============================================================
func runCmdOut(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()
	return strings.TrimSpace(buf.String()), err
}

func runDocker(timeout time.Duration, args ...string) (string, error) {
	out, err := runCmdOut(timeout, "docker", args...)
	if err != nil && os.Geteuid() != 0 {
		sudoArgs := append([]string{"-n", "docker"}, args...)
		if sout, serr := runCmdOut(timeout, "sudo", sudoArgs...); serr == nil || !strings.Contains(sout, "password is required") {
			return sout, serr
		}
	}
	return out, err
}

func runUfw(args ...string) (string, error) {
	if os.Geteuid() == 0 {
		return runCmdOut(5*time.Second, "ufw", args...)
	}
	sudoArgs := append([]string{"-n", "ufw"}, args...)
	return runCmdOut(5*time.Second, "sudo", sudoArgs...)
}

func handleUfwStatus(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	if _, err := exec.LookPath("ufw"); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false, "active": false, "rules": []any{}})
		return
	}
	out, err := runUfw("status", "numbered")
	if err != nil && out == "" {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err != nil && strings.Contains(strings.ToLower(out), "error:") {
		writeErr(w, http.StatusForbidden, out)
		return
	}
	active := false
	var rules []map[string]any
	for _, line := range strings.Split(out, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "Status:") {
			active = strings.Contains(strings.ToLower(trimmed), "active") && !strings.Contains(strings.ToLower(trimmed), "inactive")
			continue
		}
		if strings.HasPrefix(trimmed, "[") {
			closeIdx := strings.Index(trimmed, "]")
			if closeIdx > 1 {
				numStr := strings.TrimSpace(trimmed[1:closeIdx])
				num, nerr := strconv.Atoi(numStr)
				if nerr == nil {
					rest := strings.TrimSpace(trimmed[closeIdx+1:])
					rules = append(rules, map[string]any{
						"num":  num,
						"rule": rest,
					})
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"installed": true,
		"active":    active,
		"raw":       out,
		"rules":     rules,
	})
}

func isValidUfwTarget(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for _, ch := range s {
		if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '.' || ch == ':' || ch == '/' || ch == '-' || ch == '_') {
			return false
		}
	}
	return true
}

func handleUfwRule(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Action string `json:"action"` // allow, deny, limit
		Target string `json:"target"` // e.g. 80/tcp, 3000, 1.2.3.4
		From   string `json:"from"`   // optional IP/CIDR
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	if req.Action != "allow" && req.Action != "deny" && req.Action != "limit" {
		writeErr(w, http.StatusBadRequest, "invalid action (allow/deny/limit)")
		return
	}
	if !isValidUfwTarget(req.Target) {
		writeErr(w, http.StatusBadRequest, "invalid port or target")
		return
	}
	args := []string{req.Action}
	if req.From != "" {
		if !isValidUfwTarget(req.From) {
			writeErr(w, http.StatusBadRequest, "invalid source IP")
			return
		}
		args = append(args, "from", req.From, "to", "any", "port", req.Target)
	} else {
		args = append(args, req.Target)
	}
	out, err := runUfw(args...)
	if err != nil {
		writeErr(w, http.StatusBadRequest, out)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func handleUfwDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		Num int `json:"num"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Num <= 0 {
		writeErr(w, http.StatusBadRequest, "valid rule number required")
		return
	}
	out, err := runUfw("--force", "delete", strconv.Itoa(req.Num))
	if err != nil {
		writeErr(w, http.StatusBadRequest, out)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func handleUfwToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Enable bool `json:"enable"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	var out string
	var err error
	if req.Enable {
		out, err = runUfw("--force", "enable")
	} else {
		out, err = runUfw("disable")
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, out)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func handleUfwLogs(w http.ResponseWriter, r *http.Request) {
	if data, err := os.ReadFile("/var/log/ufw.log"); err == nil {
		lines := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
		if len(lines) > 150 {
			lines = lines[len(lines)-150:]
		}
		writeJSON(w, http.StatusOK, map[string]any{"source": "/var/log/ufw.log", "lines": lines})
		return
	}
	out, err := runCmdOut(5*time.Second, "journalctl", "-k", "-n", "150", "--no-pager")
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"source": "unavailable", "lines": []string{}})
		return
	}
	var filtered []string
	for _, l := range strings.Split(out, "\n") {
		if strings.Contains(l, "UFW") {
			filtered = append(filtered, l)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"source": "journalctl -k", "lines": filtered})
}

// ============================================================
// Nginx Management
// ============================================================
func isNginxConfPath(p string) (string, bool) {
	clean := filepath.Clean(p)
	if !strings.HasPrefix(clean, "/etc/nginx/") && clean != "/etc/nginx/nginx.conf" {
		return "", false
	}
	return clean, true
}

func checkUpstreamUp(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return false
	}
	host := u.Host
	if !strings.Contains(host, ":") {
		if u.Scheme == "https" {
			host += ":443"
		} else {
			host += ":80"
		}
	}
	conn, err := net.DialTimeout("tcp", host, 150*time.Millisecond)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func parseNginxRoutes(siteName, sitePath string, enabled bool) []map[string]any {
	data, err := os.ReadFile(sitePath)
	if err != nil {
		return nil
	}
	type srvBlock struct {
		domains   []string
		listens   []string
		upstreams []string
		roots     []string
	}
	var blocks []srvBlock
	cur := srvBlock{}
	inServer := false
	depth := 0

	addUnique := func(slice []string, v string) []string {
		for _, s := range slice {
			if s == v {
				return slice
			}
		}
		return append(slice, v)
	}

	for _, rawLine := range strings.Split(string(data), "\n") {
		if idx := strings.Index(rawLine, "#"); idx != -1 {
			rawLine = rawLine[:idx]
		}
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if !inServer && strings.HasPrefix(line, "server") && strings.Contains(line, "{") {
			inServer = true
			depth = strings.Count(line, "{") - strings.Count(line, "}")
			cur = srvBlock{}
			continue
		}
		if inServer {
			depth += strings.Count(line, "{") - strings.Count(line, "}")
			clean := strings.TrimSuffix(line, ";")
			fields := strings.Fields(clean)
			if len(fields) >= 2 {
				switch fields[0] {
				case "server_name":
					for _, d := range fields[1:] {
						cur.domains = addUnique(cur.domains, strings.TrimSuffix(d, ";"))
					}
				case "listen":
					cur.listens = addUnique(cur.listens, strings.Join(fields[1:], " "))
				case "proxy_pass":
					cur.upstreams = addUnique(cur.upstreams, strings.TrimSuffix(fields[1], ";"))
				case "root":
					cur.roots = addUnique(cur.roots, strings.TrimSuffix(fields[1], ";"))
				}
			}
			if depth <= 0 {
				inServer = false
				if len(cur.domains) > 0 || len(cur.upstreams) > 0 || len(cur.roots) > 0 {
					blocks = append(blocks, cur)
				}
			}
		}
	}

	var out []map[string]any
	for _, b := range blocks {
		up := false
		for _, u := range b.upstreams {
			if checkUpstreamUp(u) {
				up = true
				break
			}
		}
		out = append(out, map[string]any{
			"site":      siteName,
			"path":      sitePath,
			"enabled":   enabled,
			"domains":   b.domains,
			"listens":   b.listens,
			"upstreams": b.upstreams,
			"roots":     b.roots,
			"up":        up,
		})
	}
	return out
}

func handleNginxStatus(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false})
		return
	}
	nginxBin, err := exec.LookPath("nginx")
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false})
		return
	}
	verOut, _ := runCmdOut(3*time.Second, nginxBin, "-v")
	activeOut, _ := runCmdOut(3*time.Second, "systemctl", "is-active", "nginx")
	active := activeOut == "active"
	if !active {
		if pg, perr := runCmdOut(2*time.Second, "pgrep", "-x", "nginx"); perr == nil && pg != "" {
			active = true
		}
	}

	enabledSet := map[string]bool{}
	if ents, eerr := os.ReadDir("/etc/nginx/sites-enabled"); eerr == nil {
		for _, e := range ents {
			enabledSet[e.Name()] = true
		}
	}

	var sites []map[string]any
	if _, serr := os.Stat("/etc/nginx/nginx.conf"); serr == nil {
		sites = append(sites, map[string]any{
			"name":    "nginx.conf",
			"path":    "/etc/nginx/nginx.conf",
			"enabled": true,
		})
	}
	for _, dir := range []string{"/etc/nginx/sites-available", "/etc/nginx/conf.d", "/etc/nginx/http.d"} {
		ents, derr := os.ReadDir(dir)
		if derr != nil {
			continue
		}
		for _, e := range ents {
			if e.IsDir() {
				continue
			}
			isEnabled := dir == "/etc/nginx/conf.d" || dir == "/etc/nginx/http.d" || enabledSet[e.Name()]
			sites = append(sites, map[string]any{
				"name":    e.Name(),
				"path":    filepath.Join(dir, e.Name()),
				"enabled": isEnabled,
			})
		}
	}

	routes := []map[string]any{}
	for _, s := range sites {
		sName, _ := s["name"].(string)
		sPath, _ := s["path"].(string)
		sEnabled, _ := s["enabled"].(bool)
		if sName == "nginx.conf" {
			continue
		}
		routes = append(routes, parseNginxRoutes(sName, sPath, sEnabled)...)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"installed": true,
		"active":    active,
		"version":   verOut,
		"sites":     sites,
		"routes":    routes,
	})
}

func handleNginxSite(w http.ResponseWriter, r *http.Request) {
	p, ok := isNginxConfPath(r.URL.Query().Get("path"))
	if !ok {
		writeErr(w, http.StatusBadRequest, "invalid nginx config path")
		return
	}
	data, err := os.ReadFile(p)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": p, "content": string(data)})
}

func handleNginxSave(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	p, ok := isNginxConfPath(req.Path)
	if !ok {
		writeErr(w, http.StatusBadRequest, "invalid nginx config path")
		return
	}
	prev, hadPrev := os.ReadFile(p)
	if err := os.WriteFile(p, []byte(req.Content), 0644); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	testOut, testErr := runCmdOut(5*time.Second, "nginx", "-t")
	if testErr != nil {
		if hadPrev == nil {
			_ = os.WriteFile(p, prev, 0644)
		}
		writeErr(w, http.StatusBadRequest, "nginx -t failed (reverted):\n"+testOut)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "test": testOut})
}

func handleNginxReload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	if out, err := runCmdOut(5*time.Second, "nginx", "-t"); err != nil {
		writeErr(w, http.StatusBadRequest, out)
		return
	}
	out, err := runCmdOut(5*time.Second, "systemctl", "reload", "nginx")
	if err != nil {
		out, err = runCmdOut(5*time.Second, "nginx", "-s", "reload")
		if err != nil {
			writeErr(w, http.StatusInternalServerError, out)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func handleNginxLogs(w http.ResponseWriter, r *http.Request) {
	logType := r.URL.Query().Get("type")
	logPath := "/var/log/nginx/error.log"
	if logType == "access" {
		logPath = "/var/log/nginx/access.log"
	}
	data, err := os.ReadFile(logPath)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"source": logPath, "lines": []string{"Log dosyası okunamadı: " + err.Error()}})
		return
	}
	lines := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
	if len(lines) > 150 {
		lines = lines[len(lines)-150:]
	}
	writeJSON(w, http.StatusOK, map[string]any{"source": logPath, "lines": lines})
}

// ============================================================
// Apps / Package Manager (apt / apk)
// ============================================================
func runPrivileged(timeout time.Duration, name string, args ...string) (string, error) {
	if os.Geteuid() == 0 {
		return runCmdOut(timeout, name, args...)
	}
	sudoArgs := append([]string{"-n", name}, args...)
	return runCmdOut(timeout, "sudo", sudoArgs...)
}

func detectPkgManager() string {
	if _, err := exec.LookPath("apt-get"); err == nil {
		return "apt"
	}
	if _, err := exec.LookPath("dnf"); err == nil {
		return "dnf"
	}
	if _, err := exec.LookPath("pacman"); err == nil {
		return "pacman"
	}
	if _, err := exec.LookPath("apk"); err == nil {
		return "apk"
	}
	return ""
}

func handleAppsList(w http.ResponseWriter, r *http.Request) {
	mgr := detectPkgManager()
	if mgr == "" {
		writeJSON(w, http.StatusOK, map[string]any{"manager": "none", "installed": []any{}, "upgradable": []any{}, "updateCount": 0})
		return
	}

	var installed []map[string]string
	var upgradable []map[string]string

	if mgr == "apt" {
		out, _ := runCmdOut(10*time.Second, "dpkg-query", "-W", "-f=${Package}\t${Version}\t${binary:Summary}\n")
		for _, line := range strings.Split(out, "\n") {
			if line == "" {
				continue
			}
			parts := strings.SplitN(line, "\t", 3)
			pkg := parts[0]
			ver := ""
			desc := ""
			if len(parts) > 1 {
				ver = parts[1]
			}
			if len(parts) > 2 {
				desc = parts[2]
			}
			installed = append(installed, map[string]string{"name": pkg, "version": ver, "summary": desc})
		}

		upOut, _ := runCmdOut(10*time.Second, "apt", "list", "--upgradable")
		for _, line := range strings.Split(upOut, "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "Listing") || strings.HasPrefix(line, "WARNING:") {
				continue
			}
			// e.g. curl/noble-updates 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				name := strings.SplitN(fields[0], "/", 2)[0]
				newVer := fields[1]
				oldVer := ""
				if idx := strings.Index(line, "upgradable from: "); idx != -1 {
					oldVer = strings.TrimSuffix(line[idx+len("upgradable from: "):], "]")
				}
				upgradable = append(upgradable, map[string]string{"name": name, "version": oldVer, "newVersion": newVer})
			}
		}
	} else if mgr == "apk" {
		out, _ := runCmdOut(10*time.Second, "apk", "info", "-v")
		for _, line := range strings.Split(out, "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "WARNING:") || strings.HasPrefix(line, "ERROR:") {
				continue
			}
			// split last-but-one hyphen for name-ver-rel
			idx := strings.LastIndex(line, "-")
			if idx > 0 {
				idx2 := strings.LastIndex(line[:idx], "-")
				if idx2 > 0 {
					idx = idx2
				}
			}
			name := line
			ver := ""
			if idx > 0 {
				name = line[:idx]
				ver = line[idx+1:]
			}
			installed = append(installed, map[string]string{"name": name, "version": ver, "summary": "Alpine package"})
		}

		upOut, _ := runCmdOut(10*time.Second, "apk", "version", "-l", "<")
		for _, line := range strings.Split(upOut, "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "Installed:") || strings.HasPrefix(line, "WARNING:") || strings.HasPrefix(line, "ERROR:") {
				continue
			}
			fields := strings.Fields(line)
			if len(fields) >= 3 && fields[1] == "<" {
				upgradable = append(upgradable, map[string]string{"name": fields[0], "version": fields[0], "newVersion": fields[2]})
			}
		}
	} else if mgr == "dnf" {
		out, _ := runCmdOut(10*time.Second, "rpm", "-qa", "--qf", "%{NAME}\t%{VERSION}-%{RELEASE}\t%{SUMMARY}\n")
		for _, line := range strings.Split(out, "\n") {
			if line == "" {
				continue
			}
			parts := strings.SplitN(line, "\t", 3)
			ver := ""
			desc := ""
			if len(parts) > 1 {
				ver = parts[1]
			}
			if len(parts) > 2 {
				desc = parts[2]
			}
			installed = append(installed, map[string]string{"name": parts[0], "version": ver, "summary": desc})
		}
		upOut, _ := runCmdOut(15*time.Second, "dnf", "check-update", "-q")
		for _, line := range strings.Split(upOut, "\n") {
			fields := strings.Fields(strings.TrimSpace(line))
			if len(fields) >= 2 && strings.Contains(fields[0], ".") {
				name := strings.SplitN(fields[0], ".", 2)[0]
				upgradable = append(upgradable, map[string]string{"name": name, "version": "-", "newVersion": fields[1]})
			}
		}
	} else if mgr == "pacman" {
		out, _ := runCmdOut(10*time.Second, "pacman", "-Q")
		for _, line := range strings.Split(out, "\n") {
			trimmed := strings.TrimSpace(line)
			low := strings.ToLower(trimmed)
			if trimmed == "" || strings.HasPrefix(low, "warning:") || strings.HasPrefix(low, "error:") {
				continue
			}
			fields := strings.Fields(trimmed)
			if len(fields) == 2 {
				installed = append(installed, map[string]string{"name": fields[0], "version": fields[1], "summary": "Arch/Manjaro package"})
			}
		}
		upOut, _ := runCmdOut(10*time.Second, "pacman", "-Qu")
		for _, line := range strings.Split(upOut, "\n") {
			trimmed := strings.TrimSpace(line)
			low := strings.ToLower(trimmed)
			if trimmed == "" || strings.HasPrefix(low, "warning:") || strings.HasPrefix(low, "error:") {
				continue
			}
			fields := strings.Fields(trimmed)
			if len(fields) >= 4 && fields[2] == "->" {
				upgradable = append(upgradable, map[string]string{"name": fields[0], "version": fields[1], "newVersion": fields[3]})
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"manager":     mgr,
		"installed":   installed,
		"upgradable":  upgradable,
		"updateCount": len(upgradable),
	})
}

func handleAppsUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	mgr := detectPkgManager()
	var out string
	var err error
	if mgr == "apt" {
		out, err = runPrivileged(60*time.Second, "apt-get", "update")
	} else if mgr == "dnf" {
		out, err = runPrivileged(60*time.Second, "dnf", "makecache")
	} else if mgr == "pacman" {
		out, err = runPrivileged(60*time.Second, "pacman", "-Sy")
	} else if mgr == "apk" {
		out, err = runPrivileged(60*time.Second, "apk", "update")
	} else {
		writeErr(w, http.StatusBadRequest, "no supported package manager (apt/dnf/pacman/apk)")
		return
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, out)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func handleAppsUpgrade(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	mgr := detectPkgManager()
	var out string
	var err error
	if mgr == "apt" {
		out, err = runPrivileged(180*time.Second, "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "upgrade", "-y")
	} else if mgr == "dnf" {
		out, err = runPrivileged(180*time.Second, "dnf", "upgrade", "-y")
	} else if mgr == "pacman" {
		out, err = runPrivileged(180*time.Second, "pacman", "-Syu", "--noconfirm")
	} else if mgr == "apk" {
		out, err = runPrivileged(180*time.Second, "apk", "upgrade")
	} else {
		writeErr(w, http.StatusBadRequest, "no supported package manager (apt/dnf/pacman/apk)")
		return
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, out)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

// ============================================================
// Disk Cleaner & Space Analyzer
// ============================================================
func dirSizeBytes(path string) (int64, int) {
	var total int64
	var count int
	_ = filepath.WalkDir(path, func(_ string, d os.DirEntry, err error) error {
		if err != nil || d == nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			total += info.Size()
			count++
		}
		return nil
	})
	return total, count
}

func oldLogsStats() (int64, int, []string) {
	var total int64
	var count int
	var files []string
	_ = filepath.WalkDir("/var/log", func(p string, d os.DirEntry, err error) error {
		if err != nil || d == nil || d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.HasSuffix(name, ".gz") || strings.HasSuffix(name, ".old") || strings.HasSuffix(name, ".1") || strings.HasSuffix(name, ".2") {
			if info, ierr := d.Info(); ierr == nil {
				total += info.Size()
				count++
				files = append(files, p)
			}
		}
		return nil
	})
	return total, count, files
}

func handleCleanerScan(w http.ResponseWriter, r *http.Request) {
	var targets []map[string]any

	// 1. APT cache
	if _, err := os.Stat("/var/cache/apt/archives"); err == nil {
		sz, cnt := dirSizeBytes("/var/cache/apt/archives")
		targets = append(targets, map[string]any{
			"id":    "apt",
			"name":  "APT Package Cache",
			"path":  "/var/cache/apt/archives",
			"bytes": sz,
			"count": cnt,
		})
	}

	// 2. Systemd Journal logs
	if _, err := exec.LookPath("journalctl"); err == nil {
		out, _ := runCmdOut(4*time.Second, "journalctl", "--disk-usage")
		var jBytes int64
		// e.g. "Archived and active journals take up 216.0M in the file system."
		for _, tok := range strings.Fields(out) {
			if strings.HasSuffix(tok, "G") || strings.HasSuffix(tok, "M") || strings.HasSuffix(tok, "K") {
				unit := tok[len(tok)-1]
				if val, perr := strconv.ParseFloat(tok[:len(tok)-1], 64); perr == nil {
					if unit == 'G' {
						jBytes = int64(val * 1024 * 1024 * 1024)
					} else if unit == 'M' {
						jBytes = int64(val * 1024 * 1024)
					} else if unit == 'K' {
						jBytes = int64(val * 1024)
					}
					break
				}
			}
		}
		targets = append(targets, map[string]any{
			"id":    "journal",
			"name":  "Systemd Journal (> 7 days)",
			"path":  "/var/log/journal",
			"bytes": jBytes,
			"count": 1,
		})
	}

	// 3. Rotated / Compressed old logs
	if _, err := os.Stat("/var/log"); err == nil {
		sz, cnt, _ := oldLogsStats()
		targets = append(targets, map[string]any{
			"id":    "old_logs",
			"name":  "Rotated Logs (*.gz, *.1, *.old)",
			"path":  "/var/log",
			"bytes": sz,
			"count": cnt,
		})
	}

	// 4. npm cache
	npmDirs := []string{"/root/.npm/_cacache", "/home/ubuntu/.npm/_cacache"}
	var npmBytes int64
	var npmCount int
	npmPath := ""
	for _, nd := range npmDirs {
		if _, err := os.Stat(nd); err == nil {
			sz, cnt := dirSizeBytes(nd)
			npmBytes += sz
			npmCount += cnt
			if npmPath == "" {
				npmPath = nd
			}
		}
	}
	if npmPath != "" {
		targets = append(targets, map[string]any{
			"id":    "npm_cache",
			"name":  "npm Cache (_cacache)",
			"path":  npmPath,
			"bytes": npmBytes,
			"count": npmCount,
		})
	}

	// 5. Docker prune (if docker is available)
	if _, err := exec.LookPath("docker"); err == nil {
		if out, derr := runDocker(5*time.Second, "system", "df"); derr == nil && out != "" {
			targets = append(targets, map[string]any{
				"id":    "docker",
				"name":  "Docker Unused Images & Cache",
				"path":  "docker system prune -f",
				"bytes": int64(0),
				"count": 1,
				"note":  out,
			})
		}
	}

	// 6. Largest top-level directories
	var largeDirs []map[string]any
	duOut, _ := runCmdOut(8*time.Second, "sh", "-c", "du -sk /var/* /home/* /opt/* /workspace/* 2>/dev/null | sort -rn | head -n 12")
	for _, line := range strings.Split(duOut, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 {
			kb, _ := strconv.ParseInt(fields[0], 10, 64)
			largeDirs = append(largeDirs, map[string]any{
				"path":  fields[1],
				"bytes": kb * 1024,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"targets":   targets,
		"largeDirs": largeDirs,
	})
}

func handleCleanerClean(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Target string `json:"target"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}

	var out string
	var err error
	switch req.Target {
	case "apt":
		out, err = runPrivileged(30*time.Second, "apt-get", "clean")
	case "journal":
		out, err = runPrivileged(30*time.Second, "journalctl", "--vacuum-time=7d")
	case "old_logs":
		_, _, files := oldLogsStats()
		removed := 0
		for _, f := range files {
			if rerr := os.Remove(f); rerr == nil {
				removed++
			}
		}
		if removed == 0 && len(files) > 0 {
			out, err = runPrivileged(15*time.Second, "sh", "-c", "find /var/log -type f \\( -name '*.gz' -o -name '*.old' -o -name '*.1' -o -name '*.2' \\) -delete")
		} else {
			out = fmt.Sprintf("Removed %d rotated log file(s).", removed)
		}
	case "npm_cache":
		removed := 0
		for _, nd := range []string{"/root/.npm/_cacache", "/home/ubuntu/.npm/_cacache"} {
			if _, serr := os.Stat(nd); serr == nil {
				if rerr := os.RemoveAll(nd); rerr == nil {
					removed++
				}
			}
		}
		out = fmt.Sprintf("Cleared %d npm cache directory(s).", removed)
	case "docker":
		out, err = runDocker(60*time.Second, "system", "prune", "-f")
	default:
		writeErr(w, http.StatusBadRequest, "unknown cleanup target")
		return
	}

	if err != nil {
		writeErr(w, http.StatusBadRequest, out)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out})
}

func main() {
	workspaceRoot = os.Getenv("WORKSPACE_DIR")
	if workspaceRoot == "" {
		workspaceRoot = "/workspace"
	}
	webRoot = os.Getenv("WEB_DIR")
	if webRoot == "" {
		webRoot = "/app/web"
	}
	if pf := os.Getenv("PROFILE_FILE"); pf != "" {
		profileFilePath = pf
	}
	if err := os.MkdirAll(workspaceRoot, 0755); err != nil {
		log.Fatalf("failed to create workspace: %v", err)
	}
	if workspaceRoot == "/workspace" || os.Getenv("SEED_WORKSPACE") == "1" {
		seedWorkspace()
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/sysinfo", handleSysInfo)
	mux.HandleFunc("/api/metrics", handleMetrics)
	mux.HandleFunc("/api/diagnostics", handleDiagnostics)
	mux.HandleFunc("/api/logs/sources", handleLogSources)
	mux.HandleFunc("/api/logs/tail", handleLogTail)
	mux.HandleFunc("/api/ports", handlePorts)
	mux.HandleFunc("/api/demo-service", handleStartDemo)
	mux.HandleFunc("/api/list", handleList)
	mux.HandleFunc("/api/find", handleFind)
	mux.HandleFunc("/api/info", handleInfo)
	mux.HandleFunc("/api/mkdir", handleMkdir)
	mux.HandleFunc("/api/touch", handleTouch)
	mux.HandleFunc("/api/upload", handleUpload)
	mux.HandleFunc("/api/rename", handleRename)
	mux.HandleFunc("/api/delete", handleDelete)
	mux.HandleFunc("/api/chmod", handleChmod)
	mux.HandleFunc("/api/zip", handleZip)
	mux.HandleFunc("/api/unzip", handleUnzip)
	mux.HandleFunc("/api/file", handleFile)
	mux.HandleFunc("/api/term/exec", handleTermExec)
	mux.HandleFunc("/api/term/allowlist", handleTermAllowlist)
	mux.HandleFunc("/api/term/complete", handleTermComplete)
	mux.HandleFunc("/api/term/ws", handleTermWS)
	mux.HandleFunc("/api/ufw/status", handleUfwStatus)
	mux.HandleFunc("/api/ufw/rule", handleUfwRule)
	mux.HandleFunc("/api/ufw/delete", handleUfwDelete)
	mux.HandleFunc("/api/ufw/toggle", handleUfwToggle)
	mux.HandleFunc("/api/ufw/logs", handleUfwLogs)
	mux.HandleFunc("/api/fail2ban/status", handleFail2banStatus)
	mux.HandleFunc("/api/fail2ban/ban", handleFail2banBan)
	mux.HandleFunc("/api/fail2ban/unban", handleFail2banUnban)
	mux.HandleFunc("/api/fail2ban/logs", handleFail2banLogs)
	mux.HandleFunc("/api/fail2ban/install", handleFail2banInstall)
	mux.HandleFunc("/api/fail2ban/config", handleFail2banConfig)
	mux.HandleFunc("/api/mail/status", handleMailStatus)
	mux.HandleFunc("/api/mail/queue", handleMailQueueAction)
	mux.HandleFunc("/api/mail/logs", handleMailLogs)
	mux.HandleFunc("/api/k8s/status", handleK8sStatus)
	mux.HandleFunc("/api/k8s/action", handleK8sAction)
	mux.HandleFunc("/api/k8s/logs", handleK8sLogs)
	mux.HandleFunc("/api/office/status", handleOfficeStatus)
	mux.HandleFunc("/api/office/action", handleOfficeAction)
	mux.HandleFunc("/api/git/status", handleGitStatus)
	mux.HandleFunc("/api/git/diff", handleGitDiff)
	mux.HandleFunc("/api/git/action", handleGitAction)
	mux.HandleFunc("/api/git/github", handleGitHubInfo)
	mux.HandleFunc("/api/nginx/status", handleNginxStatus)
	mux.HandleFunc("/api/nginx/site", handleNginxSite)
	mux.HandleFunc("/api/nginx/save", handleNginxSave)
	mux.HandleFunc("/api/nginx/reload", handleNginxReload)
	mux.HandleFunc("/api/nginx/logs", handleNginxLogs)
	mux.HandleFunc("/api/apache/status", handleApacheStatus)
	mux.HandleFunc("/api/apache/site", handleApacheSite)
	mux.HandleFunc("/api/apache/reload", handleApacheReload)
	mux.HandleFunc("/api/apache/logs", handleApacheLogs)
	mux.HandleFunc("/api/apps/list", handleAppsList)
	mux.HandleFunc("/api/apps/update", handleAppsUpdate)
	mux.HandleFunc("/api/apps/upgrade", handleAppsUpgrade)
	mux.HandleFunc("/api/cleaner/scan", handleCleanerScan)
	mux.HandleFunc("/api/cleaner/clean", handleCleanerClean)
	mux.HandleFunc("/api/cron/list", handleCronList)
	mux.HandleFunc("/api/cron/save", handleCronSave)
	mux.HandleFunc("/api/cron/toggle", handleCronToggle)
	mux.HandleFunc("/api/cron/delete", handleCronDelete)
	mux.HandleFunc("/api/cron/run", handleCronRun)
	mux.HandleFunc("/api/docker/list", handleDockerList)
	mux.HandleFunc("/api/docker/action", handleDockerAction)
	mux.HandleFunc("/api/docker/logs", handleDockerLogs)
	mux.HandleFunc("/api/ai/config", handleAIConfig)
	mux.HandleFunc("/api/ai/models", handleAIModels)
	mux.HandleFunc("/api/ai/chat", handleAIChat)
	mux.HandleFunc("/api/ai/history", handleAIHistory)
	mux.HandleFunc("/api/db/test", handleDBTest)
	mux.HandleFunc("/api/db/schema", handleDBSchema)
	mux.HandleFunc("/api/db/query", handleDBQuery)
	mux.HandleFunc("/api/vps/deploy", handleVPSDeploy)
	mux.HandleFunc("/api/vps/connect", handleVPSConnect)
	mux.HandleFunc("/api/vps/uninstall", handleVPSUninstall)
	mux.HandleFunc("/api/vps/tunnels", handleVPSTunnels)
	mux.HandleFunc("/api/vps/disconnect", handleVPSDisconnect)
	mux.HandleFunc("/vps-tunnel/", handleVPSTunnelProxy)
	mux.HandleFunc("/api/profile/state", handleProfileState)
	mux.HandleFunc("/api/storage/status", handleStorageStatus)
	mux.HandleFunc("/api/storage/mode", handleStorageMode)
	mux.HandleFunc("/api/storage/state", handleStorageState)
	mux.HandleFunc("/api/audit/logs", handleAuditLogs)
	mux.HandleFunc("/api/logs/system-auth", handleSystemAuthLogs)
	mux.HandleFunc("/api/users/list", handleUsersList)
	mux.HandleFunc("/api/users/create", handleUsersCreate)
	mux.HandleFunc("/api/users/delete", handleUsersDelete)
	mux.HandleFunc("/api/users/limits", handleUserLimits)
	mux.HandleFunc("/api/groups/list", handleGroupsList)
	mux.HandleFunc("/api/groups/create", handleGroupsCreate)
	mux.HandleFunc("/api/groups/member", handleGroupsMember)
	mux.HandleFunc("/api/groups/delete", handleGroupsDelete)
	mux.HandleFunc("/api/fs/chown", handleChown)
	mux.HandleFunc("/api/fs/acl", handleFsACL)
	mux.HandleFunc("/api/proc/kill", handleProcKill)
	mux.HandleFunc("/api/bundle/export", handleBundleExport)
	mux.HandleFunc("/api/bundle/import", handleBundleImport)
	mux.HandleFunc("/proxy/", handleProxy)
	mux.HandleFunc("/proxy-ext", handleProxyExternal)
	mux.HandleFunc("/mcp", handleMCP)

	// Serve static web files (including .wasm with proper MIME type)
	fs := http.FileServer(http.Dir(webRoot))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if strings.HasSuffix(r.URL.Path, ".wasm") {
			w.Header().Set("Content-Type", "application/wasm")
		}
		fs.ServeHTTP(w, r)
	})

	addr := os.Getenv("BIND_ADDR")
	if addr == "" {
		addr = "127.0.0.1:17420"
	}
	if host, _, err := net.SplitHostPort(addr); err == nil {
		if host != "127.0.0.1" && host != "localhost" && host != "::1" {
			log.Printf("WARNING: BIND_ADDR=%s exposes WasmOS beyond loopback. Use 127.0.0.1 with an SSH tunnel for secure access.", addr)
		}
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if strings.HasPrefix(origin, "http://localhost:") || strings.HasPrefix(origin, "http://127.0.0.1:") {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Wasmos-User, X-Wasmos-DB")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
	log.Printf("Wasm Linux Explorer listening on %s (workspace=%s, web=%s)", addr, workspaceRoot, webRoot)
	log.Fatal(http.ListenAndServe(addr, handler))
}
