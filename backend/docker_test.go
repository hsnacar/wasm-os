package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"testing"
)

func TestDockerValidationAndPermissions(t *testing.T) {
	if _, err := exec.LookPath("docker"); err != nil {
		// If docker is absent, handleDockerList should still return 200 with installed=false
		req := httptest.NewRequest(http.MethodGet, "/api/docker/list", nil)
		w := httptest.NewRecorder()
		handleDockerList(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 when docker absent, got %d", w.Code)
		}
		return
	}

	// Invalid container ID/action must fail with 400 (if canManage) or 403 (if restricted)
	reqBadID := httptest.NewRequest(http.MethodPost, "/api/docker/action", bytes.NewBufferString(`{"id":"bad;rm -rf /","action":"restart"}`))
	wBadID := httptest.NewRecorder()
	handleDockerAction(wBadID, reqBadID)
	if wBadID.Code != http.StatusBadRequest && wBadID.Code != http.StatusForbidden {
		t.Fatalf("expected 400 or 403 for invalid docker id, got %d", wBadID.Code)
	}

	reqBadAct := httptest.NewRequest(http.MethodPost, "/api/docker/action", bytes.NewBufferString(`{"id":"my-container","action":"exec_bad"}`))
	wBadAct := httptest.NewRecorder()
	handleDockerAction(wBadAct, reqBadAct)
	if wBadAct.Code != http.StatusBadRequest && wBadAct.Code != http.StatusForbidden {
		t.Fatalf("expected 400 or 403 for invalid docker action, got %d", wBadAct.Code)
	}
}
