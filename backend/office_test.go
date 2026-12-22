package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestXLSXAndDOCXRoundTrip(t *testing.T) {
	rows := [][]string{
		{"Name", "Amount", "Note"},
		{"Server", "12.5", "VPS & hosting"},
		{"Domain", "15", "Annual"},
	}
	xb, err := buildXLSX(rows)
	if err != nil {
		t.Fatalf("buildXLSX failed: %v", err)
	}
	gotRows, err := parseXLSX(xb)
	if err != nil {
		t.Fatalf("parseXLSX failed: %v", err)
	}
	if len(gotRows) != 3 || gotRows[1][0] != "Server" || gotRows[1][1] != "12.5" || gotRows[1][2] != "VPS & hosting" {
		t.Fatalf("unexpected xlsx roundtrip rows: %+v", gotRows)
	}

	paras := []string{"WasmOS Office Test", "Second paragraph with <special> & chars."}
	db, err := buildDOCX(paras)
	if err != nil {
		t.Fatalf("buildDOCX failed: %v", err)
	}
	gotParas, err := parseDOCX(db)
	if err != nil {
		t.Fatalf("parseDOCX failed: %v", err)
	}
	if len(gotParas) != 2 || gotParas[0] != "WasmOS Office Test" || gotParas[1] != "Second paragraph with <special> & chars." {
		t.Fatalf("unexpected docx roundtrip paragraphs: %+v", gotParas)
	}
}

func TestOfficeSaveAndOpenHandlers(t *testing.T) {
	oldWS := workspaceRoot
	tmp := t.TempDir()
	workspaceRoot = tmp
	defer func() { workspaceRoot = oldWS }()

	// Save & open .xlsx
	body, _ := json.Marshal(map[string]any{
		"path": "budget.xlsx",
		"kind": "sheet",
		"rows": [][]string{{"Item", "Cost"}, {"CPU", "40"}},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/office/save", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handleOfficeSave(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("office save failed (%d): %s", w.Code, w.Body.String())
	}

	openReq := httptest.NewRequest(http.MethodGet, "/api/office/open?path=budget.xlsx", nil)
	ow := httptest.NewRecorder()
	handleOfficeOpen(ow, openReq)
	if ow.Code != http.StatusOK {
		t.Fatalf("office open failed (%d): %s", ow.Code, ow.Body.String())
	}
	var out struct {
		Kind string     `json:"kind"`
		Rows [][]string `json:"rows"`
	}
	if err := json.Unmarshal(ow.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if out.Kind != "sheet" || len(out.Rows) != 2 || out.Rows[1][0] != "CPU" || out.Rows[1][1] != "40" {
		t.Fatalf("unexpected office open output: %+v", out)
	}

	// Path traversal blocked
	badReq := httptest.NewRequest(http.MethodGet, "/api/office/open?path="+filepath.Join("..", "etc", "passwd"), nil)
	bw := httptest.NewRecorder()
	handleOfficeOpen(bw, badReq)
	if bw.Code != http.StatusForbidden && bw.Code != http.StatusNotFound {
		t.Fatalf("expected 403 or 404 for traversal, got %d", bw.Code)
	}
}
