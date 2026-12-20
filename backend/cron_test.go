package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestValidateCronSchedule(t *testing.T) {
	valid := []string{"* * * * *", "0 3 * * *", "*/15 9-17 * * 1-5", "@reboot", "@daily", "@hourly"}
	for _, s := range valid {
		if !validateCronSchedule(s) {
			t.Fatalf("expected valid cron schedule: %q", s)
		}
	}
	invalid := []string{"", "* * *", "1 2 3 4 5 6", "@unknown", "bad;cmd * * * *"}
	for _, s := range invalid {
		if validateCronSchedule(s) {
			t.Fatalf("expected invalid cron schedule: %q", s)
		}
	}
}

func TestParseAndFormatCrontabLines(t *testing.T) {
	raw := `# comment line
PATH=/usr/bin:/bin
0 3 * * * /usr/local/bin/backup.sh # nightly backup
# [WASMOS_DISABLED] */5 * * * * echo hi
`
	lines, jobs := parseCrontabLines(raw)
	if len(lines) != 4 {
		t.Fatalf("expected 4 raw lines, got %d", len(lines))
	}
	if len(jobs) != 2 {
		t.Fatalf("expected 2 parsed jobs, got %d", len(jobs))
	}
	if jobs[0].Schedule != "0 3 * * *" || jobs[0].Command != "/usr/local/bin/backup.sh" || jobs[0].Comment != "nightly backup" || !jobs[0].Enabled {
		t.Fatalf("unexpected job[0]: %+v", jobs[0])
	}
	if jobs[1].Schedule != "*/5 * * * *" || jobs[1].Command != "echo hi" || jobs[1].Enabled {
		t.Fatalf("unexpected job[1]: %+v", jobs[1])
	}
	reformatted := formatCronLine(jobs[1].Schedule, jobs[1].Command, jobs[1].Comment, false)
	if reformatted != "# [WASMOS_DISABLED] */5 * * * * echo hi" {
		t.Fatalf("unexpected formatted disabled line: %q", reformatted)
	}
}

func TestCronSaveAndRunBlockDangerousCommands(t *testing.T) {
	reqSave := httptest.NewRequest(http.MethodPost, "/api/cron/save", bytes.NewBufferString(`{"schedule":"0 3 * * *","command":"rm -rf /"}`))
	wSave := httptest.NewRecorder()
	handleCronSave(wSave, reqSave)
	if wSave.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for dangerous cron save, got %d: %s", wSave.Code, wSave.Body.String())
	}

	reqRun := httptest.NewRequest(http.MethodPost, "/api/cron/run", bytes.NewBufferString(`{"command":"rm -rf /"}`))
	wRun := httptest.NewRecorder()
	handleCronRun(wRun, reqRun)
	if wRun.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for dangerous cron run, got %d: %s", wRun.Code, wRun.Body.String())
	}
}
