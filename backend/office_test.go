package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOfficeDockerHelpersAndValidation(t *testing.T) {
	if p, err := validateOfficePort(0); err != nil || p != officeDefaultPort {
		t.Fatalf("expected default port %d, got %d (%v)", officeDefaultPort, p, err)
	}
	if _, err := validateOfficePort(8080); err == nil {
		t.Fatalf("expected error for restricted port 8080")
	}
	if _, err := validateOfficePort(80); err == nil {
		t.Fatalf("expected error for privileged port 80")
	}

	exists, running, img, port := parseOfficeInspect("true|lscr.io/linuxserver/libreoffice:latest|13000")
	if !exists || !running || img != officeDefaultImage || port != 13000 {
		t.Fatalf("unexpected inspect parse: exists=%v running=%v img=%q port=%d", exists, running, img, port)
	}

	exists2, running2, _, _ := parseOfficeInspect("")
	if exists2 || running2 {
		t.Fatalf("expected empty inspect to report exists=false")
	}

	// Unsupported action or unauthorized user must be rejected
	req := httptest.NewRequest(http.MethodPost, "/api/office/action", bytes.NewBufferString(`{"action":"invalid"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handleOfficeAction(w, req)
	if w.Code != http.StatusBadRequest && w.Code != http.StatusForbidden {
		t.Fatalf("expected 400 or 403, got %d: %s", w.Code, w.Body.String())
	}
}
