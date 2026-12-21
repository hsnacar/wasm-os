package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	defaultAIBaseURL = "https://integrate.api.nvidia.com/v1"
	defaultAIModel   = "qwen/qwen4-35b-a3b"
)

type aiConfig struct {
	BaseURL string `json:"baseUrl"`
	Model   string `json:"model"`
	APIKey  string `json:"apiKey,omitempty"`
}

func loadAIConfig(r *http.Request) aiConfig {
	cfg := aiConfig{
		BaseURL: defaultAIBaseURL,
		Model:   defaultAIModel,
	}
	eff := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(r, eff)
	if err != nil {
		return cfg
	}
	defer db.Close()
	raw := getKV(db, "ai_config")
	if strings.TrimSpace(raw) != "" {
		var saved aiConfig
		if json.Unmarshal([]byte(raw), &saved) == nil {
			if strings.TrimSpace(saved.BaseURL) != "" {
				cfg.BaseURL = strings.TrimSpace(saved.BaseURL)
			}
			if strings.TrimSpace(saved.Model) != "" {
				cfg.Model = strings.TrimSpace(saved.Model)
			}
			cfg.APIKey = strings.TrimSpace(saved.APIKey)
		}
	}
	return cfg
}

func saveAIConfig(r *http.Request, cfg aiConfig) error {
	b, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	eff := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(r, eff)
	if err != nil {
		return err
	}
	defer db.Close()
	return setKV(db, "ai_config", string(b))
}

func maskAPIKey(k string) string {
	if len(k) <= 8 {
		if k == "" {
			return ""
		}
		return "****"
	}
	return k[:6] + "..." + k[len(k)-4:]
}

func handleAIConfig(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cfg := loadAIConfig(r)
		writeJSON(w, http.StatusOK, map[string]any{
			"baseUrl":    cfg.BaseURL,
			"model":      cfg.Model,
			"hasKey":     cfg.APIKey != "",
			"keyPreview": maskAPIKey(cfg.APIKey),
		})
	case http.MethodPost:
		var req struct {
			BaseURL string `json:"baseUrl"`
			Model   string `json:"model"`
			APIKey  string `json:"apiKey"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 32*1024)).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		cur := loadAIConfig(r)
		if u := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/"); u != "" {
			cur.BaseURL = u
		}
		if m := strings.TrimSpace(req.Model); m != "" {
			cur.Model = m
		}
		if k := strings.TrimSpace(req.APIKey); k != "" {
			cur.APIKey = k
		}
		if err := saveAIConfig(r, cur); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		logAudit(r, "ai_config_save", cur.BaseURL, "model="+cur.Model)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"baseUrl":    cur.BaseURL,
			"model":      cur.Model,
			"hasKey":     cur.APIKey != "",
			"keyPreview": maskAPIKey(cur.APIKey),
		})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET or POST required")
	}
}

func handleAIModels(w http.ResponseWriter, r *http.Request) {
	cfg := loadAIConfig(r)
	base := strings.TrimRight(strings.TrimSpace(r.URL.Query().Get("baseUrl")), "/")
	if base == "" {
		base = cfg.BaseURL
	}
	endpoint := base + "/models"
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode >= 400 {
		writeErr(w, http.StatusBadGateway, fmt.Sprintf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw))))
		return
	}
	var doc struct {
		Data []struct {
			ID            string `json:"id"`
			SupportsTools bool   `json:"supports_tools"`
		} `json:"data"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		writeErr(w, http.StatusBadGateway, "invalid models response")
		return
	}
	models := make([]map[string]any, 0, len(doc.Data))
	for _, m := range doc.Data {
		if m.ID != "" {
			models = append(models, map[string]any{"id": m.ID, "tools": m.SupportsTools})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"models": models})
}

func buildOpenAIToolsFromMCP() []map[string]any {
	mcpDefs := getMCPToolDefinitions()
	out := make([]map[string]any, 0, len(mcpDefs))
	for _, d := range mcpDefs {
		out = append(out, map[string]any{
			"type": "function",
			"function": map[string]any{
				"name":        d["name"],
				"description": d["description"],
				"parameters":  d["inputSchema"],
			},
		})
	}
	return out
}

type aiChatRecord struct {
	Role      string        `json:"role"`
	Content   string        `json:"content"`
	ToolCalls []aiToolTrace `json:"toolCalls,omitempty"`
	Ts        string        `json:"ts,omitempty"`
}

type aiChatSession struct {
	ID        string         `json:"id"`
	Title     string         `json:"title"`
	UpdatedAt string         `json:"updatedAt"`
	Messages  []aiChatRecord `json:"messages"`
}

func loadAISessions(r *http.Request) []aiChatSession {
	eff := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(r, eff)
	if err != nil {
		return []aiChatSession{}
	}
	defer db.Close()
	raw := getKV(db, "ai_chat_sessions")
	if strings.TrimSpace(raw) != "" {
		var list []aiChatSession
		if json.Unmarshal([]byte(raw), &list) == nil {
			return list
		}
	}
	// Migrate legacy single history if present
	legacyRaw := getKV(db, "ai_chat_history")
	if strings.TrimSpace(legacyRaw) != "" {
		var old []aiChatRecord
		if json.Unmarshal([]byte(legacyRaw), &old) == nil && len(old) > 0 {
			title := "Önceki Sohbet"
			for _, m := range old {
				if m.Role == "user" && strings.TrimSpace(m.Content) != "" {
					rns := []rune(strings.TrimSpace(m.Content))
					if len(rns) > 42 {
						title = string(rns[:42]) + "…"
					} else {
						title = string(rns)
					}
					break
				}
			}
			return []aiChatSession{{
				ID:        "chat-legacy",
				Title:     title,
				UpdatedAt: time.Now().UTC().Format(time.RFC3339),
				Messages:  old,
			}}
		}
	}
	return []aiChatSession{}
}

func saveAISessions(r *http.Request, list []aiChatSession) {
	if len(list) > 30 {
		list = list[:30]
	}
	b, err := json.Marshal(list)
	if err != nil {
		return
	}
	eff := resolveEffectiveUser(r)
	storageMu.Lock()
	defer storageMu.Unlock()
	db, err := openStorageDB(r, eff)
	if err != nil {
		return
	}
	defer db.Close()
	_ = setKV(db, "ai_chat_sessions", string(b))
}

func handleAIHistory(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		sessions := loadAISessions(r)
		// Keep backwards-compatible "history" field for latest session
		latest := []aiChatRecord{}
		if len(sessions) > 0 {
			latest = sessions[0].Messages
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"sessions": sessions,
			"history":  latest,
		})
	case http.MethodPost, http.MethodDelete:
		var req struct {
			Action string `json:"action"` // delete | clear
			ID     string `json:"id"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(nil, r.Body, 8*1024)).Decode(&req)
		if req.Action == "delete" && req.ID != "" {
			sessions := loadAISessions(r)
			next := make([]aiChatSession, 0, len(sessions))
			for _, s := range sessions {
				if s.ID != req.ID {
					next = append(next, s)
				}
			}
			saveAISessions(r, next)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sessions": next})
			return
		}
		saveAISessions(r, []aiChatSession{})
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sessions": []aiChatSession{}})
	default:
		writeErr(w, http.StatusMethodNotAllowed, "GET, POST or DELETE required")
	}
}

type aiToolTrace struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
	Output    string `json:"output"`
	IsError   bool   `json:"isError"`
}

func handleAIChat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req struct {
		SessionID string `json:"sessionId"`
		Message   string `json:"message"`
		History   []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"history"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 256*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	msg := strings.TrimSpace(req.Message)
	if msg == "" {
		writeErr(w, http.StatusBadRequest, "message required")
		return
	}

	cfg := loadAIConfig(r)
	if cfg.APIKey == "" {
		writeErr(w, http.StatusBadRequest, "AI API anahtarı tanımlanmamış (Denetim Masası -> MCP & AI bölümünden ekleyin)")
		return
	}

	effUser := resolveEffectiveUser(r)
	sysPrompt := fmt.Sprintf(
		"Sen WasmOS Linux sistem asistanısın. Aktif Linux kullanıcısı: %s (superuser=%v). "+
			"Kullanıcının isteğini yerine getirmek için elindeki MCP araçlarını (docker_list, docker_action, cron_list, system_metrics, nginx_status, list_files, run_command vb.) kullan. "+
			"ÖNEMLİ GÜVENLİK VE TANI KURALLARI: "+
			"1) Sistem servislerini (nginx -t, apache2ctl -t, systemctl, ufw vb.) test ederken superuser=true ise 'sudo -n' ile çalıştır; sudo olmadan çalıştırılan 'nginx -t' /etc/letsencrypt/live okuyamadığı için sahte hata üretir. "+
			"2) /etc/letsencrypt/live/ veya SSL özel anahtarlarının (privkey.pem) izinlerini ASLA 644 veya www-data yapmayı önerme; gerçek nginx master süreci root olarak çalışıp sertifikayı okur. "+
			"3) Araçlardan gelen gerçek çıktıları net, kısa ve Türkçe özetle; uydurma veri yazma.",
		effUser, isEffectiveSuperUser(r),
	)

	messages := []map[string]any{
		{"role": "system", "content": sysPrompt},
	}
	for _, h := range req.History {
		if (h.Role == "user" || h.Role == "assistant") && strings.TrimSpace(h.Content) != "" {
			messages = append(messages, map[string]any{"role": h.Role, "content": h.Content})
		}
	}
	messages = append(messages, map[string]any{"role": "user", "content": msg})

	tools := buildOpenAIToolsFromMCP()
	traces := []aiToolTrace{}
	client := &http.Client{Timeout: 90 * time.Second}

	var finalReply string
	for step := 0; step < 6; step++ {
		payload := map[string]any{
			"model":       cfg.Model,
			"messages":    messages,
			"tools":       tools,
			"tool_choice": "auto",
			"temperature": 0.2,
			"max_tokens":  1024,
		}
		pb, _ := json.Marshal(payload)

		ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
		endpoint := strings.TrimRight(cfg.BaseURL, "/") + "/chat/completions"
		httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(pb))
		if err != nil {
			cancel()
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		httpReq.Header.Set("Content-Type", "application/json")
		httpReq.Header.Set("Authorization", "Bearer "+cfg.APIKey)

		resp, err := client.Do(httpReq)
		if err != nil {
			cancel()
			writeErr(w, http.StatusBadGateway, "AI API bağlantı hatası: "+err.Error())
			return
		}
		rawBody, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		_ = resp.Body.Close()
		cancel()
		if resp.StatusCode >= 400 {
			writeErr(w, http.StatusBadGateway, fmt.Sprintf("AI API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(rawBody))))
			return
		}

		var llmResp struct {
			Choices []struct {
				Message struct {
					Role      string `json:"role"`
					Content   string `json:"content"`
					ToolCalls []struct {
						ID       string `json:"id"`
						Type     string `json:"type"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(rawBody, &llmResp); err != nil || len(llmResp.Choices) == 0 {
			writeErr(w, http.StatusBadGateway, "AI API yanıtı ayrıştırılamadı")
			return
		}

		assistantMsg := llmResp.Choices[0].Message
		if len(assistantMsg.ToolCalls) == 0 {
			finalReply = strings.TrimSpace(assistantMsg.Content)
			break
		}

		messages = append(messages, map[string]any{
			"role":       "assistant",
			"content":    assistantMsg.Content,
			"tool_calls": assistantMsg.ToolCalls,
		})

		for _, tc := range assistantMsg.ToolCalls {
			argsMap := map[string]any{}
			if strings.TrimSpace(tc.Function.Arguments) != "" {
				_ = json.Unmarshal([]byte(tc.Function.Arguments), &argsMap)
			}
			outText, isErr := dispatchMCPToolForReq(r, tc.Function.Name, argsMap)
			logAudit(r, "ai_tool_call", tc.Function.Name, tc.Function.Arguments)
			traces = append(traces, aiToolTrace{
				Name:      tc.Function.Name,
				Arguments: tc.Function.Arguments,
				Output:    outText,
				IsError:   isErr,
			})
			messages = append(messages, map[string]any{
				"role":         "tool",
				"tool_call_id": tc.ID,
				"content":      outText,
			})
		}
	}

	if finalReply == "" && len(traces) > 0 {
		finalReply = "Araç çalıştırıldı, sonuçlar yukarıdaki araç çıktılarında yer alıyor."
	}
	now := time.Now().UTC().Format(time.RFC3339)
	sid := strings.TrimSpace(req.SessionID)
	sessions := loadAISessions(r)
	newMsgs := []aiChatRecord{
		{Role: "user", Content: msg, Ts: now},
		{Role: "assistant", Content: finalReply, ToolCalls: traces, Ts: now},
	}

	foundIdx := -1
	for i, s := range sessions {
		if sid != "" && s.ID == sid {
			foundIdx = i
			break
		}
	}
	var updatedSession aiChatSession
	if foundIdx >= 0 {
		updatedSession = sessions[foundIdx]
		updatedSession.Messages = append(updatedSession.Messages, newMsgs...)
		if len(updatedSession.Messages) > 60 {
			updatedSession.Messages = updatedSession.Messages[len(updatedSession.Messages)-60:]
		}
		updatedSession.UpdatedAt = now
		// Move updated session to top
		sessions = append([]aiChatSession{updatedSession}, append(sessions[:foundIdx], sessions[foundIdx+1:]...)...)
	} else {
		if sid == "" {
			sid = fmt.Sprintf("chat-%d", time.Now().UnixNano())
		}
		title := msg
		rns := []rune(strings.TrimSpace(msg))
		if len(rns) > 42 {
			title = string(rns[:42]) + "…"
		}
		updatedSession = aiChatSession{
			ID:        sid,
			Title:     title,
			UpdatedAt: now,
			Messages:  newMsgs,
		}
		sessions = append([]aiChatSession{updatedSession}, sessions...)
	}
	saveAISessions(r, sessions)

	writeJSON(w, http.StatusOK, map[string]any{
		"reply":     finalReply,
		"toolCalls": traces,
		"model":     cfg.Model,
		"sessionId": updatedSession.ID,
		"title":     updatedSession.Title,
	})
}
