package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "github.com/lib/pq"
	"github.com/redis/go-redis/v9"
	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
	_ "modernc.org/sqlite"
)

type dbConnConfig struct {
	Type             string `json:"type"` // postgres | mongodb | sqlite | redis
	ConnectionString string `json:"connectionString"`
	Host             string `json:"host"`
	Port             int    `json:"port"`
	User             string `json:"user"`
	Password         string `json:"password"`
	Database         string `json:"database"`
	SSLMode          string `json:"sslMode"`
	Collection       string `json:"collection"`
	Query            string `json:"query"`
	Action           string `json:"action"` // find | aggregate | count | insertOne | deleteOne
}

func decodeDBReq(r *http.Request) (dbConnConfig, error) {
	var cfg dbConnConfig
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(&cfg); err != nil {
		return cfg, err
	}
	cfg.Type = strings.ToLower(strings.TrimSpace(cfg.Type))
	return cfg, nil
}

func buildPostgresDSN(cfg dbConnConfig) string {
	if strings.TrimSpace(cfg.ConnectionString) != "" {
		return strings.TrimSpace(cfg.ConnectionString)
	}
	host := cfg.Host
	if host == "" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = 5432
	}
	ssl := cfg.SSLMode
	if ssl == "" {
		ssl = "disable"
	}
	u := &url.URL{
		Scheme: "postgres",
		Host:   net.JoinHostPort(host, strconv.Itoa(port)),
		Path:   "/" + strings.TrimPrefix(cfg.Database, "/"),
	}
	if cfg.User != "" {
		if cfg.Password != "" {
			u.User = url.UserPassword(cfg.User, cfg.Password)
		} else {
			u.User = url.User(cfg.User)
		}
	}
	q := u.Query()
	q.Set("sslmode", ssl)
	u.RawQuery = q.Encode()
	return u.String()
}

func buildMongoURI(cfg dbConnConfig) string {
	if strings.TrimSpace(cfg.ConnectionString) != "" {
		return strings.TrimSpace(cfg.ConnectionString)
	}
	host := cfg.Host
	if host == "" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = 27017
	}
	u := &url.URL{
		Scheme: "mongodb",
		Host:   net.JoinHostPort(host, strconv.Itoa(port)),
	}
	if cfg.User != "" {
		if cfg.Password != "" {
			u.User = url.UserPassword(cfg.User, cfg.Password)
		} else {
			u.User = url.User(cfg.User)
		}
	}
	if cfg.Database != "" {
		u.Path = "/" + strings.TrimPrefix(cfg.Database, "/")
	}
	return u.String()
}

func buildRedisOpts(cfg dbConnConfig) (*redis.Options, error) {
	if strings.TrimSpace(cfg.ConnectionString) != "" {
		return redis.ParseURL(strings.TrimSpace(cfg.ConnectionString))
	}
	host := cfg.Host
	if host == "" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port <= 0 {
		port = 6379
	}
	dbNum := 0
	if cfg.Database != "" {
		if n, err := strconv.Atoi(cfg.Database); err == nil {
			dbNum = n
		}
	}
	return &redis.Options{
		Addr:     net.JoinHostPort(host, strconv.Itoa(port)),
		Password: cfg.Password,
		DB:       dbNum,
	}, nil
}

func openMongoClient(ctx context.Context, cfg dbConnConfig) (*mongo.Client, error) {
	uri := buildMongoURI(cfg)
	client, err := mongo.Connect(ctx, options.Client().ApplyURI(uri).SetServerSelectionTimeout(6*time.Second))
	if err != nil {
		return nil, err
	}
	if err := client.Ping(ctx, nil); err != nil {
		_ = client.Disconnect(context.Background())
		return nil, err
	}
	return client, nil
}

func handleDBTest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	cfg, err := decodeDBReq(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	start := time.Now()

	switch cfg.Type {
	case "postgres":
		db, err := sql.Open("postgres", buildPostgresDSN(cfg))
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer db.Close()
		var ver string
		if err := db.QueryRowContext(ctx, "SELECT version()").Scan(&ver); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": ver, "latencyMs": time.Since(start).Milliseconds()})

	case "sqlite":
		p := strings.TrimSpace(cfg.Database)
		if p == "" {
			p = strings.TrimSpace(cfg.ConnectionString)
		}
		if p == "" {
			writeErr(w, http.StatusBadRequest, "sqlite file path required")
			return
		}
		if p != ":memory:" {
			if _, err := os.Stat(p); err != nil {
				writeErr(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		db, err := sql.Open("sqlite", p)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer db.Close()
		var ver string
		if err := db.QueryRowContext(ctx, "SELECT sqlite_version()").Scan(&ver); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": "SQLite " + ver, "latencyMs": time.Since(start).Milliseconds()})

	case "mongodb":
		client, err := openMongoClient(ctx, cfg)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer client.Disconnect(context.Background())
		var res bson.M
		_ = client.Database("admin").RunCommand(ctx, bson.D{{Key: "buildInfo", Value: 1}}).Decode(&res)
		ver := fmt.Sprintf("MongoDB %v", res["version"])
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": ver, "latencyMs": time.Since(start).Milliseconds()})

	case "redis":
		opts, err := buildRedisOpts(cfg)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		rdb := redis.NewClient(opts)
		defer rdb.Close()
		pong, err := rdb.Ping(ctx).Result()
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "version": "Redis (" + pong + ")", "latencyMs": time.Since(start).Milliseconds()})

	default:
		writeErr(w, http.StatusBadRequest, "unsupported db type (use postgres, mongodb, sqlite, redis)")
	}
}

func handleDBSchema(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	cfg, err := decodeDBReq(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	switch cfg.Type {
	case "postgres":
		db, err := sql.Open("postgres", buildPostgresDSN(cfg))
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer db.Close()
		dbs := []string{}
		if rows, err := db.QueryContext(ctx, "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"); err == nil {
			defer rows.Close()
			for rows.Next() {
				var d string
				if rows.Scan(&d) == nil {
					dbs = append(dbs, d)
				}
			}
		}
		tables := []map[string]string{}
		if rows, err := db.QueryContext(ctx, "SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name LIMIT 300"); err == nil {
			defer rows.Close()
			for rows.Next() {
				var s, n, tp string
				if rows.Scan(&s, &n, &tp) == nil {
					tables = append(tables, map[string]string{"schema": s, "name": n, "kind": tp})
				}
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"databases": dbs, "items": tables})

	case "sqlite":
		p := strings.TrimSpace(cfg.Database)
		if p == "" {
			p = strings.TrimSpace(cfg.ConnectionString)
		}
		db, err := sql.Open("sqlite", p)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer db.Close()
		tables := []map[string]string{}
		rows, err := db.QueryContext(ctx, "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name")
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer rows.Close()
		for rows.Next() {
			var n, tp string
			if rows.Scan(&n, &tp) == nil {
				tables = append(tables, map[string]string{"schema": "main", "name": n, "kind": tp})
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"databases": []string{"main"}, "items": tables})

	case "mongodb":
		client, err := openMongoClient(ctx, cfg)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer client.Disconnect(context.Background())
		dbs, _ := client.ListDatabaseNames(ctx, bson.D{})
		targetDB := strings.TrimSpace(cfg.Database)
		if targetDB == "" && len(dbs) > 0 {
			for _, d := range dbs {
				if d != "admin" && d != "local" && d != "config" {
					targetDB = d
					break
				}
			}
			if targetDB == "" {
				targetDB = dbs[0]
			}
		}
		items := []map[string]string{}
		if targetDB != "" {
			cols, _ := client.Database(targetDB).ListCollectionNames(ctx, bson.D{})
			sort.Strings(cols)
			for _, c := range cols {
				items = append(items, map[string]string{"schema": targetDB, "name": c, "kind": "collection"})
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"databases": dbs, "activeDatabase": targetDB, "items": items})

	case "redis":
		opts, err := buildRedisOpts(cfg)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		rdb := redis.NewClient(opts)
		defer rdb.Close()
		keys, _, err := rdb.Scan(ctx, 0, "*", 120).Result()
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		sort.Strings(keys)
		items := make([]map[string]string, 0, len(keys))
		for _, k := range keys {
			tp, _ := rdb.Type(ctx, k).Result()
			items = append(items, map[string]string{"schema": "key", "name": k, "kind": tp})
		}
		writeJSON(w, http.StatusOK, map[string]any{"databases": []string{"db0"}, "items": items})

	default:
		writeErr(w, http.StatusBadRequest, "unsupported db type")
	}
}

func runSQLQuery(ctx context.Context, db *sql.DB, query string) (map[string]any, error) {
	start := time.Now()
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return nil, fmt.Errorf("SQL query is required")
	}
	upper := strings.ToUpper(trimmed)
	isSelect := strings.HasPrefix(upper, "SELECT") ||
		strings.HasPrefix(upper, "SHOW") ||
		strings.HasPrefix(upper, "PRAGMA") ||
		strings.HasPrefix(upper, "WITH") ||
		strings.HasPrefix(upper, "EXPLAIN") ||
		strings.Contains(upper, "RETURNING ")

	if !isSelect {
		res, err := db.ExecContext(ctx, trimmed)
		if err != nil {
			return nil, err
		}
		aff, _ := res.RowsAffected()
		return map[string]any{
			"columns":    []string{"status", "rows_affected"},
			"rows":       []map[string]any{{"status": "OK", "rows_affected": aff}},
			"rowCount":   1,
			"durationMs": time.Since(start).Milliseconds(),
			"message":    fmt.Sprintf("%d row(s) affected", aff),
		}, nil
	}

	rows, err := db.QueryContext(ctx, trimmed)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	resultRows := make([]map[string]any, 0)
	for rows.Next() && len(resultRows) < 500 {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		rowMap := make(map[string]any, len(cols))
		for i, col := range cols {
			v := vals[i]
			if b, ok := v.([]byte); ok {
				rowMap[col] = string(b)
			} else {
				rowMap[col] = v
			}
		}
		resultRows = append(resultRows, rowMap)
	}
	return map[string]any{
		"columns":    cols,
		"rows":       resultRows,
		"rowCount":   len(resultRows),
		"durationMs": time.Since(start).Milliseconds(),
	}, nil
}

func runMongoQuery(ctx context.Context, cfg dbConnConfig) (map[string]any, error) {
	start := time.Now()
	client, err := openMongoClient(ctx, cfg)
	if err != nil {
		return nil, err
	}
	defer client.Disconnect(context.Background())

	dbName := strings.TrimSpace(cfg.Database)
	colName := strings.TrimSpace(cfg.Collection)
	if dbName == "" || colName == "" {
		return nil, fmt.Errorf("database and collection are required for MongoDB query")
	}
	coll := client.Database(dbName).Collection(colName)
	qText := strings.TrimSpace(cfg.Query)
	if qText == "" {
		qText = "{}"
	}
	action := strings.ToLower(strings.TrimSpace(cfg.Action))
	if action == "" {
		if strings.HasPrefix(qText, "[") {
			action = "aggregate"
		} else {
			action = "find"
		}
	}

	var docs []bson.M
	switch action {
	case "count":
		var filter bson.M
		if err := bson.UnmarshalExtJSON([]byte(qText), true, &filter); err != nil {
			return nil, fmt.Errorf("invalid filter JSON: %w", err)
		}
		cnt, err := coll.CountDocuments(ctx, filter)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"columns":    []string{"collection", "count"},
			"rows":       []map[string]any{{"collection": colName, "count": cnt}},
			"rowCount":   1,
			"durationMs": time.Since(start).Milliseconds(),
		}, nil

	case "aggregate":
		var pipeline []bson.M
		if err := bson.UnmarshalExtJSON([]byte(qText), true, &pipeline); err != nil {
			return nil, fmt.Errorf("invalid pipeline JSON array: %w", err)
		}
		cur, err := coll.Aggregate(ctx, pipeline)
		if err != nil {
			return nil, err
		}
		defer cur.Close(ctx)
		if err := cur.All(ctx, &docs); err != nil {
			return nil, err
		}

	case "insertone":
		var doc bson.M
		if err := bson.UnmarshalExtJSON([]byte(qText), true, &doc); err != nil {
			return nil, fmt.Errorf("invalid document JSON: %w", err)
		}
		res, err := coll.InsertOne(ctx, doc)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"columns":    []string{"status", "insertedId"},
			"rows":       []map[string]any{{"status": "inserted", "insertedId": fmt.Sprintf("%v", res.InsertedID)}},
			"rowCount":   1,
			"durationMs": time.Since(start).Milliseconds(),
		}, nil

	case "deleteone":
		var filter bson.M
		if err := bson.UnmarshalExtJSON([]byte(qText), true, &filter); err != nil {
			return nil, fmt.Errorf("invalid filter JSON: %w", err)
		}
		res, err := coll.DeleteOne(ctx, filter)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"columns":    []string{"status", "deletedCount"},
			"rows":       []map[string]any{{"status": "deleted", "deletedCount": res.DeletedCount}},
			"rowCount":   1,
			"durationMs": time.Since(start).Milliseconds(),
		}, nil

	default: // find
		var filter bson.M
		if err := bson.UnmarshalExtJSON([]byte(qText), true, &filter); err != nil {
			return nil, fmt.Errorf("invalid filter JSON: %w", err)
		}
		cur, err := coll.Find(ctx, filter, options.Find().SetLimit(200))
		if err != nil {
			return nil, err
		}
		defer cur.Close(ctx)
		if err := cur.All(ctx, &docs); err != nil {
			return nil, err
		}
	}

	colSet := map[string]bool{}
	cols := []string{}
	addCol := func(k string) {
		if !colSet[k] {
			colSet[k] = true
			cols = append(cols, k)
		}
	}
	rows := make([]map[string]any, 0, len(docs))
	for _, d := range docs {
		row := make(map[string]any, len(d))
		if id, ok := d["_id"]; ok {
			addCol("_id")
			row["_id"] = fmt.Sprintf("%v", id)
		}
		keys := make([]string, 0, len(d))
		for k := range d {
			if k != "_id" {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			addCol(k)
			v := d[k]
			switch val := v.(type) {
			case bson.M, bson.A, []any, map[string]any:
				b, _ := json.Marshal(val)
				row[k] = string(b)
			default:
				row[k] = val
			}
		}
		rows = append(rows, row)
	}
	if len(cols) == 0 {
		cols = []string{"document"}
	}
	return map[string]any{
		"columns":    cols,
		"rows":       rows,
		"rowCount":   len(rows),
		"durationMs": time.Since(start).Milliseconds(),
		"documents":  docs,
	}, nil
}

func runRedisQuery(ctx context.Context, cfg dbConnConfig) (map[string]any, error) {
	start := time.Now()
	opts, err := buildRedisOpts(cfg)
	if err != nil {
		return nil, err
	}
	rdb := redis.NewClient(opts)
	defer rdb.Close()

	parts := strings.Fields(strings.TrimSpace(cfg.Query))
	if len(parts) == 0 {
		parts = []string{"INFO", "server"}
	}
	args := make([]any, len(parts))
	for i, p := range parts {
		args[i] = p
	}
	res, err := rdb.Do(ctx, args...).Result()
	if err != nil {
		return nil, err
	}
	rows := []map[string]any{}
	switch v := res.(type) {
	case []any:
		for i, item := range v {
			rows = append(rows, map[string]any{"index": i, "value": fmt.Sprintf("%v", item)})
		}
		return map[string]any{
			"columns":    []string{"index", "value"},
			"rows":       rows,
			"rowCount":   len(rows),
			"durationMs": time.Since(start).Milliseconds(),
		}, nil
	default:
		rows = append(rows, map[string]any{"command": strings.Join(parts, " "), "result": fmt.Sprintf("%v", v)})
		return map[string]any{
			"columns":    []string{"command", "result"},
			"rows":       rows,
			"rowCount":   1,
			"durationMs": time.Since(start).Milliseconds(),
		}, nil
	}
}

func handleDBQuery(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	cfg, err := decodeDBReq(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	switch cfg.Type {
	case "postgres":
		db, err := sql.Open("postgres", buildPostgresDSN(cfg))
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer db.Close()
		out, err := runSQLQuery(ctx, db, cfg.Query)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)

	case "sqlite":
		p := strings.TrimSpace(cfg.Database)
		if p == "" {
			p = strings.TrimSpace(cfg.ConnectionString)
		}
		db, err := sql.Open("sqlite", p)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		defer db.Close()
		out, err := runSQLQuery(ctx, db, cfg.Query)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)

	case "mongodb":
		out, err := runMongoQuery(ctx, cfg)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)

	case "redis":
		out, err := runRedisQuery(ctx, cfg)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, out)

	default:
		writeErr(w, http.StatusBadRequest, "unsupported db type")
	}
}
