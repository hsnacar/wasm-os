package main

import (
	"strings"
	"testing"
)

func TestBuildSystemdUnit(t *testing.T) {
	u := buildSystemdUnit("ubuntu", "/home/ubuntu/wasmos")
	for _, want := range []string{
		"After=network-online.target",
		"User=ubuntu",
		"WorkingDirectory=/home/ubuntu/wasmos",
		"Environment=BIND_ADDR=127.0.0.1:18080",
		"Environment=PROFILE_FILE=/home/ubuntu/wasmos/profile.json",
		"Environment=WEB_DIR=/home/ubuntu/wasmos/web",
		"ExecStart=/home/ubuntu/wasmos/server",
		"Restart=always",
		"WantedBy=multi-user.target",
	} {
		if !strings.Contains(u, want) {
			t.Fatalf("expected systemd unit to contain %q, got:\n%s", want, u)
		}
	}

	rootUnit := buildSystemdUnit("root", "/root/wasmos/")
	if !strings.Contains(rootUnit, "User=root") || !strings.Contains(rootUnit, "ExecStart=/root/wasmos/server") {
		t.Fatalf("unexpected root unit:\n%s", rootUnit)
	}
}

func TestBuildRemoteSudoPrefix(t *testing.T) {
	if got := buildRemoteSudoPrefix("root", "secret"); got != "" {
		t.Fatalf("expected empty prefix for root, got %q", got)
	}
	if got := buildRemoteSudoPrefix("ubuntu", ""); got != "sudo -n" {
		t.Fatalf("expected sudo -n, got %q", got)
	}
	if got := buildRemoteSudoPrefix("ubuntu", "pass123"); !strings.Contains(got, "sudo -S") {
		t.Fatalf("expected sudo -S when password provided, got %q", got)
	}
}
