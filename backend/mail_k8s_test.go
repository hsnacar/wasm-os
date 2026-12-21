package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParsePostqueueJSON(t *testing.T) {
	raw := `{"queue_name":"deferred","queue_id":"A1B2C3D4E5","message_size":2048,"sender":"admin@example.com","recipients":[{"address":"user@target.com","delay_reason":"connection timed out"}]}
{"queue_name":"active","queue_id":"F6G7H8I9J0","message_size":512,"sender":"noreply@example.com","recipients":[]}`

	entries := parsePostqueueJSON(raw)
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	if entries[0].QueueID != "A1B2C3D4E5" || entries[0].QueueName != "deferred" || entries[0].Recipient != "user@target.com" || entries[0].Reason != "connection timed out" {
		t.Fatalf("unexpected first entry: %+v", entries[0])
	}
	if entries[1].QueueID != "F6G7H8I9J0" || entries[1].Recipient != "-" {
		t.Fatalf("unexpected second entry: %+v", entries[1])
	}
}

func TestParseK8sPodsJSON(t *testing.T) {
	raw := []byte(`{
  "items": [
    {
      "metadata": {"name": "web-0", "namespace": "prod"},
      "spec": {"nodeName": "node-1"},
      "status": {
        "phase": "Running",
        "containerStatuses": [
          {"ready": true, "restartCount": 1},
          {"ready": false, "restartCount": 2}
        ]
      }
    }
  ]
}`)
	pods := parseK8sPodsJSON(raw)
	if len(pods) != 1 {
		t.Fatalf("expected 1 pod, got %d", len(pods))
	}
	if pods[0].Namespace != "prod" || pods[0].Name != "web-0" || pods[0].Ready != "1/2" || pods[0].Restarts != 3 || pods[0].Node != "node-1" {
		t.Fatalf("unexpected pod: %+v", pods[0])
	}
}

func TestMailAndK8sValidation(t *testing.T) {
	// Invalid queueId on /api/mail/queue
	req := httptest.NewRequest(http.MethodPost, "/api/mail/queue", strings.NewReader(`{"action":"delete","queueId":"bad;rm -rf"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handleMailQueueAction(w, req)
	if w.Code != http.StatusBadRequest && w.Code != http.StatusForbidden {
		t.Fatalf("expected 400 or 403 for invalid queueId, got %d: %s", w.Code, w.Body.String())
	}

	// Invalid k8s name
	if validK8sNameRe.MatchString("Bad_Name!") {
		t.Fatalf("expected Bad_Name! to fail validK8sNameRe")
	}
	if !validK8sNameRe.MatchString("nginx-deploy-1") {
		t.Fatalf("expected nginx-deploy-1 to pass validK8sNameRe")
	}
}
