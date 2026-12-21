package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestAIConfigAndToolCallingAgent(t *testing.T) {
	// Mock OpenAI / NVIDIA NIM compatible server
	turn := 0
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer nvapi-test-123456" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		turn++
		w.Header().Set("Content-Type", "application/json")
		if turn == 1 {
			// Ask agent to call docker_list
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{
						"message": map[string]any{
							"role":    "assistant",
							"content": "",
							"tool_calls": []map[string]any{
								{
									"id":   "call_1",
									"type": "function",
									"function": map[string]any{
										"name":      "docker_list",
										"arguments": "{}",
									},
								},
							},
						},
					},
				},
			})
			return
		}
		// Final reply after tool result
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{
					"message": map[string]any{
						"role":    "assistant",
						"content": "Docker kontrol edildi ve sonuçlar listelendi.",
					},
				},
			},
		})
	}))
	defer mockLLM.Close()

	testDB := filepath.Join(t.TempDir(), "ai_test.db")

	// 1. Save AI config
	cfgBody, _ := json.Marshal(map[string]string{
		"baseUrl": mockLLM.URL,
		"model":   "meta/llama-3.3-70b-instruct",
		"apiKey":  "nvapi-test-123456",
	})
	reqSave := httptest.NewRequest(http.MethodPost, "/api/ai/config", bytes.NewReader(cfgBody))
	reqSave.Header.Set("X-Wasmos-DB", testDB)
	wSave := httptest.NewRecorder()
	handleAIConfig(wSave, reqSave)
	if wSave.Code != http.StatusOK {
		t.Fatalf("expected 200 saving AI config, got %d: %s", wSave.Code, wSave.Body.String())
	}

	// 2. Verify key is masked on GET
	reqGet := httptest.NewRequest(http.MethodGet, "/api/ai/config", nil)
	reqGet.Header.Set("X-Wasmos-DB", testDB)
	wGet := httptest.NewRecorder()
	handleAIConfig(wGet, reqGet)
	if wGet.Code != http.StatusOK || strings.Contains(wGet.Body.String(), "nvapi-test-123456") {
		t.Fatalf("expected masked key on GET /api/ai/config, got: %s", wGet.Body.String())
	}

	// 3. Chat triggers tool_calls -> executes docker_list -> returns final reply + trace
	reqChat := httptest.NewRequest(http.MethodPost, "/api/ai/chat", bytes.NewBufferString(`{"message":"Docker containerlari listele"}`))
	reqChat.Header.Set("X-Wasmos-DB", testDB)
	wChat := httptest.NewRecorder()
	handleAIChat(wChat, reqChat)
	if wChat.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/ai/chat, got %d: %s", wChat.Code, wChat.Body.String())
	}
	var chatOut struct {
		Reply     string        `json:"reply"`
		ToolCalls []aiToolTrace `json:"toolCalls"`
	}
	if err := json.Unmarshal(wChat.Body.Bytes(), &chatOut); err != nil {
		t.Fatal(err)
	}
	if len(chatOut.ToolCalls) != 1 || chatOut.ToolCalls[0].Name != "docker_list" {
		t.Fatalf("expected 1 docker_list tool call, got: %+v", chatOut.ToolCalls)
	}
	if !strings.Contains(chatOut.Reply, "Docker kontrol edildi") {
		t.Fatalf("unexpected reply: %s", chatOut.Reply)
	}

	// 4. Verify chat history persisted in SQLite
	reqHist := httptest.NewRequest(http.MethodGet, "/api/ai/history", nil)
	reqHist.Header.Set("X-Wasmos-DB", testDB)
	wHist := httptest.NewRecorder()
	handleAIHistory(wHist, reqHist)
	if wHist.Code != http.StatusOK || !strings.Contains(wHist.Body.String(), "Docker containerlari listele") {
		t.Fatalf("expected persisted AI history, got %d: %s", wHist.Code, wHist.Body.String())
	}
}
