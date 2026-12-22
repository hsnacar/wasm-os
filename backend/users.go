package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var validLinuxUserRe = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,30}$`)

type linuxUserInfo struct {
	Username string `json:"username"`
	UID      int    `json:"uid"`
	GID      int    `json:"gid"`
	Home     string `json:"home"`
	Shell    string `json:"shell"`
	IsSudo   bool   `json:"isSudo"`
}

func currentProcessUser() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	if env := os.Getenv("USER"); env != "" {
		return env
	}
	return "root"
}

func isProcessSuperUser() bool {
	if os.Geteuid() == 0 {
		return true
	}
	_, err := runCmdOut(2*time.Second, "sudo", "-n", "true")
	return err == nil
}

func resolveEffectiveUser(r *http.Request) string {
	base := currentProcessUser()
	if r == nil {
		return base
	}
	reqUser := strings.TrimSpace(r.Header.Get("X-Wasmos-User"))
	if reqUser == "" || reqUser == base {
		return base
	}
	if validLinuxUserRe.MatchString(reqUser) && isProcessSuperUser() {
		return reqUser
	}
	return base
}

func lookupUserInfo(username string) (linuxUserInfo, bool) {
	for _, u := range listSystemLinuxUsers() {
		if u.Username == username {
			return u, true
		}
	}
	if u, err := user.Lookup(username); err == nil {
		uid, _ := strconv.Atoi(u.Uid)
		gid, _ := strconv.Atoi(u.Gid)
		return linuxUserInfo{Username: u.Username, UID: uid, GID: gid, Home: u.HomeDir, IsSudo: uid == 0}, true
	}
	return linuxUserInfo{}, false
}

func isEffectiveSuperUser(r *http.Request) bool {
	if !isProcessSuperUser() {
		return false
	}
	eff := resolveEffectiveUser(r)
	if eff == currentProcessUser() {
		return true
	}
	info, ok := lookupUserInfo(eff)
	return ok && info.IsSudo
}

func resolveUserRoot(r *http.Request) string {
	eff := resolveEffectiveUser(r)
	if isEffectiveSuperUser(r) {
		return workspaceRoot
	}
	if info, ok := lookupUserInfo(eff); ok && info.Home != "" {
		return info.Home
	}
	return workspaceRoot
}

func listSystemLinuxUsers() []linuxUserInfo {
	out := []linuxUserInfo{}
	sudoMembers := map[string]bool{"root": true}
	if grpRaw, err := os.ReadFile("/etc/group"); err == nil {
		for _, line := range strings.Split(string(grpRaw), "\n") {
			parts := strings.Split(line, ":")
			if len(parts) >= 4 && (parts[0] == "sudo" || parts[0] == "wheel" || parts[0] == "admin") {
				for _, m := range strings.Split(parts[3], ",") {
					m = strings.TrimSpace(m)
					if m != "" {
						sudoMembers[m] = true
					}
				}
			}
		}
	}

	raw, err := os.ReadFile("/etc/passwd")
	if err != nil {
		cur := currentProcessUser()
		return []linuxUserInfo{{Username: cur, UID: os.Getuid(), GID: os.Getgid(), Home: os.Getenv("HOME"), Shell: "/bin/bash", IsSudo: isProcessSuperUser()}}
	}
	for _, line := range strings.Split(string(raw), "\n") {
		parts := strings.Split(line, ":")
		if len(parts) < 7 {
			continue
		}
		uname := parts[0]
		uid, _ := strconv.Atoi(parts[2])
		gid, _ := strconv.Atoi(parts[3])
		home := parts[5]
		shell := parts[6]
		if strings.Contains(shell, "nologin") || strings.Contains(shell, "/bin/false") {
			continue
		}
		if uid != 0 && (uid < 1000 || uid >= 65534) {
			continue
		}
		out = append(out, linuxUserInfo{
			Username: uname,
			UID:      uid,
			GID:      gid,
			Home:     home,
			Shell:    shell,
			IsSudo:   sudoMembers[uname],
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].UID == 0 {
			return true
		}
		if out[j].UID == 0 {
			return false
		}
		return out[i].Username < out[j].Username
	})
	return out
}

func handleUsersList(w http.ResponseWriter, r *http.Request) {
	base := currentProcessUser()
	eff := resolveEffectiveUser(r)
	super := isEffectiveSuperUser(r)
	users := []linuxUserInfo{}
	if super {
		users = listSystemLinuxUsers()
	} else {
		for _, u := range listSystemLinuxUsers() {
			if u.Username == eff {
				users = append(users, u)
				break
			}
		}
		if len(users) == 0 {
			users = append(users, linuxUserInfo{Username: eff, UID: os.Getuid(), GID: os.Getgid(), IsSudo: false})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"processUser":   base,
		"effectiveUser": eff,
		"isSuperUser":   super,
		"users":         users,
	})
}

func handleUsersCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser (root/sudo) privileges required")
		return
	}
	var req struct {
		Username  string `json:"username"`
		Password  string `json:"password"`
		HomeDir   string `json:"homeDir"`
		GrantSudo bool   `json:"grantSudo"`
		Theme     string `json:"theme"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	uname := strings.TrimSpace(req.Username)
	if !validLinuxUserRe.MatchString(uname) || uname == "root" {
		writeErr(w, http.StatusBadRequest, "invalid linux username (lowercase a-z, 0-9, _, -)")
		return
	}
	if len(req.Password) < 4 {
		writeErr(w, http.StatusBadRequest, "password must be at least 4 characters")
		return
	}

	if _, err := exec.LookPath("useradd"); err == nil {
		args := []string{"-m", "-s", "/bin/bash"}
		if h := strings.TrimSpace(req.HomeDir); h != "" && strings.HasPrefix(h, "/") {
			args = append(args, "-d", h)
		}
		args = append(args, uname)
		if out, err := runPrivileged(10*time.Second, "useradd", args...); err != nil {
			writeErr(w, http.StatusBadRequest, "useradd failed: "+out)
			return
		}
	} else {
		// Alpine BusyBox adduser fallback
		args := []string{"-D", "-s", "/bin/sh"}
		if h := strings.TrimSpace(req.HomeDir); h != "" && strings.HasPrefix(h, "/") {
			args = append(args, "-h", h)
		}
		args = append(args, uname)
		if out, err := runPrivileged(10*time.Second, "adduser", args...); err != nil {
			writeErr(w, http.StatusBadRequest, "adduser failed: "+out)
			return
		}
	}

	// Set password via chpasswd
	chCmd := fmt.Sprintf("printf '%%s:%%s\\n' %q %q | chpasswd", uname, req.Password)
	if os.Geteuid() != 0 {
		chCmd = fmt.Sprintf("printf '%%s:%%s\\n' %q %q | sudo -n chpasswd", uname, req.Password)
	}
	if out, err := runCmdOut(5*time.Second, "sh", "-c", chCmd); err != nil {
		writeErr(w, http.StatusBadRequest, "chpasswd failed: "+out)
		return
	}

	if req.GrantSudo {
		_, _ = runPrivileged(5*time.Second, "usermod", "-aG", detectSudoGroup(), uname)
	}

	theme := strings.TrimSpace(req.Theme)
	if theme != "mono" {
		theme = "default"
	}
	if db, derr := openStorageDB(nil, uname); derr == nil {
		_ = setKV(db, "storage_mode", "sqlite")
		_ = setKV(db, "preferences", fmt.Sprintf(`{"lang":"tr","theme":%q,"fileManager":{"viewMode":"list","sortBy":"name","sortAsc":true},"allowedHosts":[]}`, theme))
		_ = db.Close()
	}

	logAudit(r, "user_create", uname, fmt.Sprintf("sudo=%v,theme=%s", req.GrantSudo, theme))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "username": uname})
}

func detectSudoGroup() string {
	data, err := os.ReadFile("/etc/group")
	if err == nil {
		hasWheel := false
		for _, ln := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(ln, "sudo:") {
				return "sudo"
			}
			if strings.HasPrefix(ln, "wheel:") {
				hasWheel = true
			}
		}
		if hasWheel {
			return "wheel"
		}
	}
	return "sudo"
}

func handleUsersDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser (root/sudo) privileges required")
		return
	}
	var req struct {
		Username   string `json:"username"`
		RemoveHome bool   `json:"removeHome"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	uname := strings.TrimSpace(req.Username)
	cur := currentProcessUser()
	if !validLinuxUserRe.MatchString(uname) || uname == "root" || uname == cur {
		writeErr(w, http.StatusBadRequest, "cannot delete root, active process user, or invalid user")
		return
	}
	if _, err := exec.LookPath("userdel"); err == nil {
		args := []string{}
		if req.RemoveHome {
			args = append(args, "-r")
		}
		args = append(args, uname)
		if out, err := runPrivileged(10*time.Second, "userdel", args...); err != nil {
			writeErr(w, http.StatusBadRequest, "userdel failed: "+out)
			return
		}
	} else {
		args := []string{}
		if req.RemoveHome {
			args = append(args, "--remove-home")
		}
		args = append(args, uname)
		if out, err := runPrivileged(10*time.Second, "deluser", args...); err != nil {
			writeErr(w, http.StatusBadRequest, "deluser failed: "+out)
			return
		}
	}
	logAudit(r, "user_delete", uname, fmt.Sprintf("removeHome=%v", req.RemoveHome))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "username": uname})
}


type linuxGroupInfo struct {
	Name    string   `json:"name"`
	GID     int      `json:"gid"`
	Members []string `json:"members"`
	Dirs    []string `json:"dirs"`
}

func readAllGroupDirMappings() map[string][]string {
	out := map[string][]string{}
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(nil, currentProcessUser())
	if err != nil {
		return out
	}
	defer db.Close()
	rows, err := db.Query(`SELECT group_name, dir_path FROM group_dirs ORDER BY group_name, dir_path`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var g, d string
		if rows.Scan(&g, &d) == nil {
			out[g] = append(out[g], d)
		}
	}
	return out
}

func getUserGroups(username string) []string {
	seen := map[string]bool{}
	groups := []string{}
	add := func(g string) {
		g = strings.TrimSpace(g)
		if g != "" && !seen[g] {
			seen[g] = true
			groups = append(groups, g)
		}
	}
	primaryGID := -1
	if info, ok := lookupUserInfo(username); ok {
		primaryGID = info.GID
	}
	if raw, err := os.ReadFile("/etc/group"); err == nil {
		for _, line := range strings.Split(string(raw), "\n") {
			parts := strings.Split(line, ":")
			if len(parts) < 4 {
				continue
			}
			gname := parts[0]
			gid, _ := strconv.Atoi(parts[2])
			if primaryGID >= 0 && gid == primaryGID {
				add(gname)
			}
			for _, m := range strings.Split(parts[3], ",") {
				if strings.TrimSpace(m) == username {
					add(gname)
				}
			}
		}
	}
	return groups
}

func getUserAllowedGroupDirs(username string) []string {
	mappings := readAllGroupDirMappings()
	if len(mappings) == 0 {
		return nil
	}
	groups := getUserGroups(username)
	seen := map[string]bool{}
	dirs := []string{}
	for _, g := range groups {
		for _, d := range mappings[g] {
			clean := filepath.Clean(d)
			if !seen[clean] {
				seen[clean] = true
				dirs = append(dirs, clean)
			}
		}
	}
	sort.Strings(dirs)
	return dirs
}

func listSystemLinuxGroups() []linuxGroupInfo {
	mappings := readAllGroupDirMappings()
	out := []linuxGroupInfo{}
	raw, err := os.ReadFile("/etc/group")
	if err != nil {
		return out
	}
	for _, line := range strings.Split(string(raw), "\n") {
		parts := strings.Split(line, ":")
		if len(parts) < 4 {
			continue
		}
		gname := parts[0]
		gid, _ := strconv.Atoi(parts[2])
		_, hasMappedDir := mappings[gname]
		isRelevant := hasMappedDir || (gid >= 1000 && gid < 65534) || gname == "sudo" || gname == "wheel" || gname == "admin" || gname == "www-data" || gname == "docker"
		if !isRelevant {
			continue
		}
		members := []string{}
		for _, m := range strings.Split(parts[3], ",") {
			m = strings.TrimSpace(m)
			if m != "" {
				members = append(members, m)
			}
		}
		out = append(out, linuxGroupInfo{
			Name:    gname,
			GID:     gid,
			Members: members,
			Dirs:    mappings[gname],
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Name < out[j].Name
	})
	return out
}

func handleGroupsList(w http.ResponseWriter, r *http.Request) {
	eff := resolveEffectiveUser(r)
	isSuper := isEffectiveSuperUser(r)
	all := listSystemLinuxGroups()
	myDirs := getUserAllowedGroupDirs(eff)
	if !isSuper {
		myGroupSet := map[string]bool{}
		for _, g := range getUserGroups(eff) {
			myGroupSet[g] = true
		}
		filtered := make([]linuxGroupInfo, 0)
		for _, g := range all {
			if myGroupSet[g.Name] {
				filtered = append(filtered, g)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"groups":      filtered,
			"myDirs":      myDirs,
			"isSuperUser": false,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"groups":      all,
		"myDirs":      myDirs,
		"isSuperUser": true,
	})
}

func handleGroupsCreate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Name      string `json:"name"`
		CreateDir bool   `json:"createDir"`
		DirPath   string `json:"dirPath"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	gname := strings.TrimSpace(req.Name)
	if !validLinuxUserRe.MatchString(gname) {
		writeErr(w, http.StatusBadRequest, "invalid group name")
		return
	}
	if _, err := exec.LookPath("groupadd"); err == nil {
		if out, err := runPrivileged(5*time.Second, "groupadd", "-f", gname); err != nil {
			writeErr(w, http.StatusBadRequest, "groupadd failed: "+out)
			return
		}
	} else {
		if out, err := runPrivileged(5*time.Second, "addgroup", gname); err != nil && !strings.Contains(out, "in use") {
			writeErr(w, http.StatusBadRequest, "addgroup failed: "+out)
			return
		}
	}
	dirPath := strings.TrimSpace(req.DirPath)
	if req.CreateDir && dirPath == "" {
		dirPath = filepath.Join("/srv/groups", gname)
	}
	if dirPath != "" {
		if !filepath.IsAbs(dirPath) {
			writeErr(w, http.StatusBadRequest, "dirPath must be absolute")
			return
		}
		dirPath = filepath.Clean(dirPath)
		_, _ = runPrivileged(5*time.Second, "mkdir", "-p", dirPath)
		_, _ = runPrivileged(5*time.Second, "chown", "root:"+gname, dirPath)
		_, _ = runPrivileged(5*time.Second, "chmod", "2770", dirPath)

		storageMu.Lock()
		if db, err := openStorageDB(nil, currentProcessUser()); err == nil {
			_, _ = db.Exec(`INSERT OR IGNORE INTO group_dirs (group_name, dir_path, created_at) VALUES (?, ?, ?)`,
				gname, dirPath, time.Now().UTC().Format(time.RFC3339))
			_ = db.Close()
		}
		storageMu.Unlock()
	}
	logAudit(r, "group_create", gname, "dir="+dirPath)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "name": gname, "dirPath": dirPath})
}

func handleGroupsMember(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Group    string `json:"group"`
		Username string `json:"username"`
		Action   string `json:"action"` // add | remove
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	gname := strings.TrimSpace(req.Group)
	uname := strings.TrimSpace(req.Username)
	if !validLinuxUserRe.MatchString(gname) || !validLinuxUserRe.MatchString(uname) {
		writeErr(w, http.StatusBadRequest, "invalid group or username")
		return
	}
	if req.Action == "remove" {
		if _, err := exec.LookPath("gpasswd"); err == nil {
			if out, err := runPrivileged(5*time.Second, "gpasswd", "-d", uname, gname); err != nil {
				writeErr(w, http.StatusBadRequest, "gpasswd failed: "+out)
				return
			}
		} else {
			if out, err := runPrivileged(5*time.Second, "delgroup", uname, gname); err != nil {
				writeErr(w, http.StatusBadRequest, "delgroup failed: "+out)
				return
			}
		}
		logAudit(r, "group_member_remove", gname, "user="+uname)
	} else {
		if _, err := exec.LookPath("usermod"); err == nil {
			if out, err := runPrivileged(5*time.Second, "usermod", "-aG", gname, uname); err != nil {
				writeErr(w, http.StatusBadRequest, "usermod failed: "+out)
				return
			}
		} else {
			if out, err := runPrivileged(5*time.Second, "addgroup", uname, gname); err != nil {
				writeErr(w, http.StatusBadRequest, "addgroup failed: "+out)
				return
			}
		}
		logAudit(r, "group_member_add", gname, "user="+uname)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleGroupsDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	gname := strings.TrimSpace(req.Name)
	if !validLinuxUserRe.MatchString(gname) || gname == "root" || gname == "sudo" || gname == "wheel" || gname == "admin" {
		writeErr(w, http.StatusBadRequest, "cannot delete protected or invalid group")
		return
	}
	storageMu.Lock()
	if db, err := openStorageDB(nil, currentProcessUser()); err == nil {
		_, _ = db.Exec(`DELETE FROM group_dirs WHERE group_name = ?`, gname)
		_ = db.Close()
	}
	storageMu.Unlock()
	if _, err := exec.LookPath("groupdel"); err == nil {
		if out, err := runPrivileged(5*time.Second, "groupdel", gname); err != nil {
			writeErr(w, http.StatusBadRequest, "groupdel failed: "+out)
			return
		}
	} else {
		if out, err := runPrivileged(5*time.Second, "delgroup", gname); err != nil {
			writeErr(w, http.StatusBadRequest, "delgroup failed: "+out)
			return
		}
	}
	logAudit(r, "group_delete", gname, "")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type userLimitInfo struct {
	Username   string `json:"username"`
	DiskMB     int    `json:"diskMB"`
	MemMB      int    `json:"memMB"`
	CPUPct     int    `json:"cpuPct"`
	DiskUsedMB int64  `json:"diskUsedMB"`
	UpdatedAt  string `json:"updatedAt,omitempty"`
}

func getUserDiskUsedMB(home string) int64 {
	if home == "" {
		return 0
	}
	out, err := runCmdOut(3*time.Second, "du", "-sm", home)
	if err == nil {
		fields := strings.Fields(out)
		if len(fields) > 0 {
			if v, perr := strconv.ParseInt(fields[0], 10, 64); perr == nil {
				return v
			}
		}
	}
	return 0
}

func handleUserLimits(w http.ResponseWriter, r *http.Request) {
	eff := resolveEffectiveUser(r)
	isSuper := isEffectiveSuperUser(r)
	switch r.Method {
	case http.MethodGet:
		targetUser := strings.TrimSpace(r.URL.Query().Get("user"))
		if targetUser == "" || !isSuper {
			targetUser = eff
		}
		res := userLimitInfo{Username: targetUser}
		storageMu.Lock()
		if db, err := openStorageDB(nil, currentProcessUser()); err == nil {
			_ = db.QueryRow(`SELECT disk_mb, mem_mb, cpu_pct, updated_at FROM user_limits WHERE username = ?`, targetUser).
				Scan(&res.DiskMB, &res.MemMB, &res.CPUPct, &res.UpdatedAt)
			_ = db.Close()
		}
		storageMu.Unlock()
		if info, ok := lookupUserInfo(targetUser); ok {
			res.DiskUsedMB = getUserDiskUsedMB(info.Home)
		}
		writeJSON(w, http.StatusOK, res)
	case http.MethodPost:
		if !isSuper {
			writeErr(w, http.StatusForbidden, "superuser privileges required")
			return
		}
		var req struct {
			Username string `json:"username"`
			DiskMB   int    `json:"diskMB"`
			MemMB    int    `json:"memMB"`
			CPUPct   int    `json:"cpuPct"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		uname := strings.TrimSpace(req.Username)
		if !validLinuxUserRe.MatchString(uname) {
			writeErr(w, http.StatusBadRequest, "invalid username")
			return
		}
		now := time.Now().UTC().Format(time.RFC3339)
		storageMu.Lock()
		if db, err := openStorageDB(nil, currentProcessUser()); err == nil {
			_, _ = db.Exec(`
				INSERT INTO user_limits (username, disk_mb, mem_mb, cpu_pct, updated_at) VALUES (?, ?, ?, ?, ?)
				ON CONFLICT(username) DO UPDATE SET disk_mb=excluded.disk_mb, mem_mb=excluded.mem_mb, cpu_pct=excluded.cpu_pct, updated_at=excluded.updated_at
			`, uname, req.DiskMB, req.MemMB, req.CPUPct, now)
			_ = db.Close()
		}
		storageMu.Unlock()

		// Best-effort systemd cgroup slice limits on Linux
		if info, ok := lookupUserInfo(uname); ok && info.UID > 0 {
			slice := fmt.Sprintf("user-%d.slice", info.UID)
			if req.MemMB > 0 {
				_, _ = runPrivileged(3*time.Second, "systemctl", "set-property", slice, fmt.Sprintf("MemoryMax=%dM", req.MemMB))
			}
			if req.CPUPct > 0 {
				_, _ = runPrivileged(3*time.Second, "systemctl", "set-property", slice, fmt.Sprintf("CPUQuota=%d%%", req.CPUPct))
			}
		}
		logAudit(r, "user_limits_set", uname, fmt.Sprintf("diskMB=%d,memMB=%d,cpuPct=%d", req.DiskMB, req.MemMB, req.CPUPct))
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
	}
}
