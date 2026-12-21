package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFail2banParsersAndValidation(t *testing.T) {
	statusOut := "Status\n|- Number of jail:      2\n`- Jail list:           sshd, nginx-http-auth"
	jails := parseFail2banJailList(statusOut)
	if len(jails) != 2 || jails[0] != "sshd" || jails[1] != "nginx-http-auth" {
		t.Fatalf("unexpected jail list: %+v", jails)
	}

	jailOut := "Status for the jail: sshd\n|- Filter\n|  |- Currently failed: 3\n|  |- Total failed:     42\n`- Actions\n   |- Currently banned: 2\n   |- Total banned:     15\n   `- Banned IP list:   192.0.2.10 198.51.100.22"
	st := parseFail2banJailStatus("sshd", jailOut)
	if st.CurrentlyFailed != 3 || st.TotalFailed != 42 || st.CurrentlyBanned != 2 || st.TotalBanned != 15 {
		t.Fatalf("unexpected jail counts: %+v", st)
	}
	if len(st.BannedIPs) != 2 || st.BannedIPs[0] != "192.0.2.10" || st.BannedIPs[1] != "198.51.100.22" {
		t.Fatalf("unexpected banned IPs: %+v", st.BannedIPs)
	}

	// Invalid IP must be rejected (400 if superuser, 403 if restricted)
	req := httptest.NewRequest(http.MethodPost, "/api/fail2ban/unban", bytes.NewBufferString(`{"jail":"sshd","ip":"not-an-ip"}`))
	w := httptest.NewRecorder()
	handleFail2banUnban(w, req)
	if w.Code != http.StatusBadRequest && w.Code != http.StatusForbidden {
		t.Fatalf("expected 400 or 403 for invalid IP, got %d", w.Code)
	}
}
