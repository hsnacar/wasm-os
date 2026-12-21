// ============================================================
// Module: WasmOS AI Assistant (NVIDIA NIM / OpenAI + MCP Agent)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { openWindow } from "../../core/windowManager.js";

const chatHistory = [];
let aiSessions = [];
let activeSessionId = "";

const AI_EMPTY_MSG = `<div class="empty">Merhaba! NVIDIA AI veya OpenAI uyumlu API'nizi bağlayıp Docker, Cron, Dosyalar ve Sistem araçlarını doğal dille yönetebilirsiniz.</div>`;

export function initAIModule() {
  const toolbar = createToolbar({
    groups: [
      {
        flex: "1",
        items: [
          {
            type: "button",
            id: "btn-ai-new-chat",
            className: "btn btn-primary btn-sm",
            text: "+ Yeni Chat",
            onClick: () => startNewAIChat(),
          },
          {
            type: "select",
            id: "ai-session-select",
            className: "modal-input",
            flex: "1 1 210px",
          },
          {
            type: "button",
            id: "btn-ai-del-chat",
            className: "btn btn-sm btn-danger",
            text: "🗑",
            title: "Seçili Sohbeti Sil",
            onClick: deleteActiveAIChat,
          },
          {
            type: "button",
            id: "btn-ai-settings",
            className: "btn btn-sm",
            text: "⚙ API",
            onClick: () => {
              openWindow("win-accounts");
              document.querySelector('.cp-nav-item[data-cp="mcp"]')?.click();
            },
          },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;box-sizing:border-box;padding:12px;gap:10px;">
      <div id="ai-status-banner" class="subtitle-inline" style="display:flex;justify-content:space-between;align-items:center;flex-shrink:0;">
        <span id="ai-model-badge">Model: -</span>
        <span style="font-size:11px;color:var(--muted);">MCP Araçları Aktif</span>
      </div>

      <div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;">
        <button type="button" class="btn btn-sm ai-quick-btn" data-prompt="Docker'da çalışan ve duran tüm container'ları listele.">🐳 Docker Container'ları</button>
        <button type="button" class="btn btn-sm ai-quick-btn" data-prompt="Sistemin anlık CPU, RAM ve disk durumunu özetle.">📊 Sistem Özeti</button>
        <button type="button" class="btn btn-sm ai-quick-btn" data-prompt="Tanımlı cron görevlerini listele.">⏰ Cron Görevleri</button>
        <button type="button" class="btn btn-sm ai-quick-btn" data-prompt="Son güvenlik ve işlem (audit) loglarını özetle.">🛡️ Son Audit Loglar</button>
      </div>

      <div id="ai-chat-messages" class="monitor-card" style="flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:10px;">
        <div class="empty">Merhaba! NVIDIA AI veya OpenAI uyumlu API'nizi bağlayıp Docker, Cron, Dosyalar ve Sistem araçlarını doğal dille yönetebilirsiniz.</div>
      </div>

      <div style="display:flex;gap:8px;align-items:center;flex-shrink:0;">
        <input id="ai-chat-input" class="modal-input" type="text" placeholder="Örn: Docker çalışan container'ları listele..." style="flex:1;" />
        <button id="btn-ai-send" class="btn btn-primary btn-sm" type="button">Gönder</button>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-ai",
    title: "AI Asistan (MCP Agent)",
    titleI18n: "aiTitle",
    geometry: { top: 72, left: 220, width: 660, height: 490 },
    toolbar,
    body,
    onOpen: () => {
      refreshAIStatusBanner();
      loadAIHistory();
    },
  });

  document.getElementById("ai-session-select")?.addEventListener("change", (e) => {
    const sid = e.target.value;
    if (!sid) startNewAIChat();
    else selectAISession(sid);
  });

  document.querySelectorAll(".ai-quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = document.getElementById("ai-chat-input");
      if (inp) {
        inp.value = btn.dataset.prompt || "";
        sendAIMessage();
      }
    });
  });

  document.getElementById("btn-ai-send")?.addEventListener("click", sendAIMessage);
  document.getElementById("ai-chat-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendAIMessage();
    }
  });
}

function startNewAIChat() {
  activeSessionId = "";
  chatHistory.length = 0;
  const sel = document.getElementById("ai-session-select");
  if (sel) sel.value = "";
  const box = document.getElementById("ai-chat-messages");
  if (box) box.innerHTML = AI_EMPTY_MSG;
  document.getElementById("ai-chat-input")?.focus();
}

function renderSessionDropdown() {
  const sel = document.getElementById("ai-session-select");
  if (!sel) return;
  sel.innerHTML = `<option value="">✨ Yeni Sohbet (${aiSessions.length} kayıtlı)</option>`;
  for (const s of aiSessions) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = `💬 ${s.title || s.id}`;
    sel.appendChild(opt);
  }
  sel.value = activeSessionId || "";
}

function selectAISession(sid) {
  const found = aiSessions.find((s) => s.id === sid);
  const box = document.getElementById("ai-chat-messages");
  if (!found || !box) return;
  activeSessionId = found.id;
  chatHistory.length = 0;
  box.innerHTML = "";
  for (const item of found.messages || []) {
    chatHistory.push({ role: item.role, content: item.content });
    appendChatBubble(item.role, item.content, item.toolCalls || []);
  }
  renderSessionDropdown();
}

async function deleteActiveAIChat() {
  if (!activeSessionId) {
    startNewAIChat();
    return;
  }
  const res = await fetch(apiUrl("/api/ai/history"), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ action: "delete", id: activeSessionId }),
  });
  if (res.ok) {
    const data = await res.json().catch(() => ({}));
    aiSessions = data.sessions || [];
    showNotification("Sohbet silindi.", "info");
    if (aiSessions.length > 0) selectAISession(aiSessions[0].id);
    else startNewAIChat();
    renderSessionDropdown();
  }
}

export async function loadAIHistory() {
  const box = document.getElementById("ai-chat-messages");
  if (!box) return;
  try {
    const res = await fetch(apiUrl("/api/ai/history"), { headers: apiHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    aiSessions = data.sessions || [];
    if (aiSessions.length === 0) {
      startNewAIChat();
      renderSessionDropdown();
      return;
    }
    const targetId = activeSessionId && aiSessions.some((s) => s.id === activeSessionId)
      ? activeSessionId
      : aiSessions[0].id;
    selectAISession(targetId);
  } catch {}
}

export async function refreshAIStatusBanner() {
  const badge = document.getElementById("ai-model-badge");
  if (!badge) return;
  try {
    const res = await fetch(apiUrl("/api/ai/config"), { headers: apiHeaders() });
    if (!res.ok) return;
    const cfg = await res.json();
    badge.innerHTML = cfg.hasKey
      ? `✅ <strong>${escapeHtml(cfg.model)}</strong> <span style="opacity:0.7;">(${escapeHtml(cfg.keyPreview)})</span>`
      : `⚠️ API anahtarı yok — <button type="button" class="btn btn-sm" id="ai-inline-cfg-btn" style="padding:1px 6px;">Ayarla</button>`;
    document.getElementById("ai-inline-cfg-btn")?.addEventListener("click", () => {
      openWindow("win-accounts");
      document.querySelector('.cp-nav-item[data-cp="mcp"]')?.click();
    });
  } catch {}
}

function appendChatBubble(role, text, toolCalls = []) {
  const box = document.getElementById("ai-chat-messages");
  if (!box) return;
  const empty = box.querySelector(".empty");
  if (empty) empty.remove();

  const wrap = document.createElement("div");
  wrap.style.cssText =
    (role === "user"
      ? "align-self:flex-end;max-width:85%;background:rgba(88,166,255,0.16);border:1px solid rgba(88,166,255,0.35);border-radius:10px;padding:8px 34px 8px 11px;font-size:12.5px;"
      : "align-self:flex-start;max-width:92%;background:rgba(255,255,255,0.04);border:1px solid var(--border);border-radius:10px;padding:8px 34px 8px 11px;font-size:12.5px;") +
    "position:relative;";

  let toolsHtml = "";
  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    toolsHtml = `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">` +
      toolCalls
        .map((tc) => `<span class="perm-badge" title="${escapeHtml(tc.output || "").slice(0, 300)}">🔧 ${escapeHtml(tc.name)}</span>`)
        .join("") +
      `</div>`;
  }
  let bodyHtml = "";
  if (role === "assistant" && typeof window.marked?.parse === "function") {
    const rendered = window.marked.parse(String(text || ""));
    const clean = rendered
      .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
      .replace(/<\/?(iframe|object|embed|form)[^>]*>/gi, "")
      .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    bodyHtml = `<div class="ai-md-body">${clean}</div>`;
  } else {
    bodyHtml = `<div style="white-space:pre-wrap;word-break:break-word;">${escapeHtml(text)}</div>`;
  }
  wrap.innerHTML = `<button type="button" class="btn btn-sm ai-copy-btn" title="Kopyala" style="position:absolute;top:6px;right:6px;padding:1px 5px;font-size:11px;opacity:0.75;">📋</button>${toolsHtml}${bodyHtml}`;
  wrap.querySelector(".ai-copy-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    try {
      await navigator.clipboard.writeText(String(text || ""));
      btn.textContent = "✓";
      showNotification("Mesaj kopyalandı.", "success", "", 1800);
      setTimeout(() => { btn.textContent = "📋"; }, 1400);
    } catch {
      showNotification("Panoya kopyalanamadı.", "warn");
    }
  });
  box.appendChild(wrap);
  box.scrollTop = box.scrollHeight;
}

async function sendAIMessage() {
  const inp = document.getElementById("ai-chat-input");
  const sendBtn = document.getElementById("btn-ai-send");
  if (!inp) return;
  const msg = inp.value.trim();
  if (!msg) return;

  inp.value = "";
  appendChatBubble("user", msg);
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.textContent = "Düşünüyor...";
  }

  try {
    const res = await fetch(apiUrl("/api/ai/chat"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ sessionId: activeSessionId, message: msg, history: chatHistory.slice(-8) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = data.error || `HTTP ${res.status} ${res.statusText || "Hata"}`;
      showNotification(errMsg, "error");
      appendChatBubble("assistant", `⛔ ${errMsg}`);
      return;
    }
    if (data.sessionId) {
      activeSessionId = data.sessionId;
    }
    chatHistory.push({ role: "user", content: msg });
    chatHistory.push({ role: "assistant", content: data.reply || "" });
    appendChatBubble("assistant", data.reply || "-", data.toolCalls || []);
    // Refresh session dropdown silently so new chat title appears immediately
    fetch(apiUrl("/api/ai/history"), { headers: apiHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((h) => {
        if (h && Array.isArray(h.sessions)) {
          aiSessions = h.sessions;
          renderSessionDropdown();
        }
      })
      .catch(() => {});
  } catch (err) {
    showNotification(err.message || "Bağlantı hatası", "error");
  } finally {
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = "Gönder";
    }
  }
}
