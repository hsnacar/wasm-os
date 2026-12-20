package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

var storageMu sync.Mutex

func getSQLiteDBPath(r *http.Request, username string) string {
	if r != nil {
		custom := strings.TrimSpace(r.Header.Get("X-Wasmos-DB"))
		if custom == "" {
			custom = strings.TrimSpace(r.URL.Query().Get("db"))
		}
		if custom != "" && strings.HasSuffix(custom, ".db") && filepath.IsAbs(custom) {
			_ = os.MkdirAll(filepath.Dir(custom), 0700)
			return filepath.Clean(custom)
		}
	}
	dir := filepath.Dir(profileFilePath)
	if dir == "" || dir == "." {
		dir = "/tmp"
	}
	base := currentProcessUser()
	if username != "" && username != base && validLinuxUserRe.MatchString(username) {
		if info, ok := lookupUserInfo(username); ok && info.Home != "" && strings.HasPrefix(info.Home, "/") {
			userDir := filepath.Join(info.Home, "wasmos")
			if err := os.MkdirAll(userDir, 0755); err != nil && isProcessSuperUser() {
				_, _ = runPrivileged(3*time.Second, "mkdir", "-p", userDir)
				_, _ = runPrivileged(3*time.Second, "chmod", "0775", userDir)
			}
			if os.Geteuid() == 0 {
				_ = os.Chown(userDir, info.UID, info.GID)
			}
			if st, serr := os.Stat(userDir); serr == nil && st.IsDir() {
				return filepath.Join(userDir, "wasmos.db")
			}
		}
		userDir := filepath.Join(dir, "users", username)
		_ = os.MkdirAll(userDir, 0700)
		return filepath.Join(userDir, "wasmos.db")
	}
	return filepath.Join(dir, "wasmos.db")
}

func openStorageDB(r *http.Request, username string) (*sql.DB, error) {
	dbPath := getSQLiteDBPath(r, username)
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, err
	}
	_, err = db.Exec(`
		CREATE TABLE IF NOT EXISTS kv_state (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS audit_logs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			ts TEXT NOT NULL,
			user TEXT NOT NULL,
			action TEXT NOT NULL,
			target TEXT NOT NULL,
			detail TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS group_dirs (
			group_name TEXT NOT NULL,
			dir_path TEXT NOT NULL,
			created_at TEXT NOT NULL,
			PRIMARY KEY (group_name, dir_path)
		);
		CREATE TABLE IF NOT EXISTS user_limits (
			username TEXT PRIMARY KEY,
			disk_mb INTEGER NOT NULL DEFAULT 0,
			mem_mb INTEGER NOT NULL DEFAULT 0,
			cpu_pct INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL
		);
	`)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func getKV(db *sql.DB, key string) string {
	var val string
	_ = db.QueryRow(`SELECT value FROM kv_state WHERE key = ?`, key).Scan(&val)
	return val
}

func setKV(db *sql.DB, key, val string) error {
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := db.Exec(`
		INSERT INTO kv_state (key, value, updated_at) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
	`, key, val, now)
	return err
}

type serverStatePayload struct {
	Mode          string          `json:"mode,omitempty"`
	Connections   json.RawMessage `json:"connections,omitempty"`
	Projects      json.RawMessage `json:"projects,omitempty"`
	DBConnections json.RawMessage `json:"dbConnections,omitempty"`
	Preferences   json.RawMessage `json:"preferences,omitempty"`
}

func readSQLiteState(db *sql.DB) serverStatePayload {
	mode := getKV(db, "storage_mode")
	if mode == "" {
		mode = "sqlite"
	}
	rawOrEmpty := func(s, fallback string) json.RawMessage {
		if strings.TrimSpace(s) == "" || !json.Valid([]byte(s)) {
			return json.RawMessage(fallback)
		}
		return json.RawMessage(s)
	}
	return serverStatePayload{
		Mode:          mode,
		Connections:   rawOrEmpty(getKV(db, "connections"), "[]"),
		Projects:      rawOrEmpty(getKV(db, "projects"), "[]"),
		DBConnections: rawOrEmpty(getKV(db, "db_connections"), "[]"),
		Preferences:   rawOrEmpty(getKV(db, "preferences"), "{}"),
	}
}

func writeSQLiteState(db *sql.DB, p serverStatePayload) error {
	if len(p.Connections) > 0 && json.Valid(p.Connections) {
		if err := setKV(db, "connections", string(p.Connections)); err != nil {
			return err
		}
	}
	if len(p.Projects) > 0 && json.Valid(p.Projects) {
		if err := setKV(db, "projects", string(p.Projects)); err != nil {
			return err
		}
	}
	if len(p.DBConnections) > 0 && json.Valid(p.DBConnections) {
		if err := setKV(db, "db_connections", string(p.DBConnections)); err != nil {
			return err
		}
	}
	if len(p.Preferences) > 0 && json.Valid(p.Preferences) {
		if err := setKV(db, "preferences", string(p.Preferences)); err != nil {
			return err
		}
	}
	return nil
}

func handleStorageStatus(w http.ResponseWriter, r *http.Request) {
	effUser := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()

	db, err := openStorageDB(r, effUser)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer db.Close()

	st := readSQLiteState(db)
	dbPath := getSQLiteDBPath(r, effUser)
	var sizeBytes int64
	if info, serr := os.Stat(dbPath); serr == nil {
		sizeBytes = info.Size()
	}

	var projArr []any
	_ = json.Unmarshal(st.Projects, &projArr)
	var dbArr []any
	_ = json.Unmarshal(st.DBConnections, &dbArr)

	writeJSON(w, http.StatusOK, map[string]any{
		"mode":      st.Mode,
		"dbPath":    dbPath,
		"sizeBytes": sizeBytes,
		"counts": map[string]int{
			"projects":      len(projArr),
			"dbConnections": len(dbArr),
		},
	})
}

func handleStorageMode(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req serverStatePayload
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 2*1024*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode != "localstorage" && mode != "sqlite" {
		writeErr(w, http.StatusBadRequest, "mode must be 'localstorage' or 'sqlite'")
		return
	}

	effUser := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()

	db, err := openStorageDB(r, effUser)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer db.Close()

	if err := setKV(db, "storage_mode", mode); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if mode == "sqlite" {
		if err := writeSQLiteState(db, req); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"mode":   mode,
		"dbPath": getSQLiteDBPath(r, effUser),
	})
}

func handleStorageState(w http.ResponseWriter, r *http.Request) {
	effUser := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()

	db, err := openStorageDB(r, effUser)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer db.Close()

	switch r.Method {
	case http.MethodGet:
		st := readSQLiteState(db)
		writeJSON(w, http.StatusOK, st)
	case http.MethodPost:
		var req serverStatePayload
		if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 2*1024*1024)).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := writeSQLiteState(db, req); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
	}
}

func logAudit(r *http.Request, action, target, detail string) {
	effUser := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()
	now := time.Now().UTC().Format(time.RFC3339)
	if db, err := openStorageDB(r, effUser); err == nil {
		_, _ = db.Exec(`INSERT INTO audit_logs (ts, user, action, target, detail) VALUES (?, ?, ?, ?, ?)`, now, effUser, action, target, detail)
		_ = db.Close()
	}
	base := currentProcessUser()
	if effUser != base {
		if hostDB, err := openStorageDB(nil, base); err == nil {
			_, _ = hostDB.Exec(`INSERT INTO audit_logs (ts, user, action, target, detail) VALUES (?, ?, ?, ?, ?)`, now, effUser, action, target, detail)
			_ = hostDB.Close()
		}
	}
}

func handleAuditLogs(w http.ResponseWriter, r *http.Request) {
	effUser := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(r, effUser)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer db.Close()
	rows, err := db.Query(`SELECT ts, user, action, target, detail FROM audit_logs ORDER BY id DESC LIMIT 150`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer rows.Close()
	lines := []string{}
	for rows.Next() {
		var ts, u, act, tgt, det string
		if rows.Scan(&ts, &u, &act, &tgt, &det) == nil {
			line := ts + " [" + u + "] " + act
			if tgt != "" {
				line += " -> " + tgt
			}
			if det != "" {
				line += " (" + det + ")"
			}
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		lines = append(lines, "No audit log entries yet.")
	}
	writeJSON(w, http.StatusOK, map[string]any{"source": "audit_logs (" + effUser + ")", "lines": lines})
}
