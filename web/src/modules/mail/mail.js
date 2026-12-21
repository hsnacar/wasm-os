// ============================================================
// Module: Mail Server Manager (Postfix / Dovecot)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml, formatBytes } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { closeWindow } from "../../core/windowManager.js";

let mailTab = "queue";

export function initMailModule() {
  const toolbar = createToolbar({
    groups: [
      {
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Kuyruk & Servisler", dataset: { mailtab: "queue" } },
          { type: "button", className: "tab", text: "Mail Logları", dataset: { mailtab: "logs" } },
        ],
      },
      {
        items: [
          {
            type: "button",
            id: "btn-mail-flush",
            className: "btn btn-primary btn-sm",
            text: "▶ Kuyruğu Gönder",
            onClick: async () => {
              const res = await fetch(apiUrl("/api/mail/queue"), {
                method: "POST",
                headers: apiHeaders({ "Content-Type": "application/json" }),
                body: JSON.stringify({ action: "flush" }),
              });
              const out = await res.json().catch(() => ({}));
              if (!res.ok) showNotification(out.error || "Flush başarısız", "error");
              else {
                showNotification("Mail kuyruğu yeniden tetiklendi.", "success");
                loadMailStatus();
              }
            },
          },
          {
            type: "button",
            id: "btn-mail-refresh",
            className: "btn btn-sm",
            text: "↻ Yenile",
            onClick: () => (mailTab === "logs" ? loadMailLogs() : loadMailStatus()),
          },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;gap:10px;padding:12px;height:100%;overflow:auto;">
      <div id="mail-pane-queue" style="display:flex;flex-direction:column;gap:10px;">
        <div id="mail-services-bar" class="diag-ports"></div>
        <div class="monitor-card" style="padding:0;overflow:hidden;">
          <div style="padding:10px 12px;border-bottom:1px solid var(--border);font-size:12.5px;"><strong>Postfix Mail Kuyruğu</strong></div>
          <div class="table-wrap" style="max-height:280px;overflow:auto;">
            <table class="file-table" style="font-size:12px;">
              <thead><tr><th>ID</th><th>Gönderen</th><th>Alıcı</th><th>Boyut</th><th>Neden</th><th></th></tr></thead>
              <tbody id="mail-queue-body"><tr><td colspan="6" class="empty">Yükleniyor...</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>
      <div id="mail-pane-logs" style="display:none;flex:1;">
        <pre id="mail-logs-pre" class="diag-pre" style="height:100%;max-height:360px;margin:0;">-</pre>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-mail",
    title: "Mail Sunucusu",
    titleI18n: "mailTitle",
    geometry: { top: 90, left: 260, width: 680, height: 460 },
    toolbar,
    body,
    onOpen: () => loadMailStatus(),
  });

  document.querySelectorAll("[data-mailtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      mailTab = btn.dataset.mailtab;
      document.querySelectorAll("[data-mailtab]").forEach((b) => b.classList.toggle("active", b === btn));
      const pq = document.getElementById("mail-pane-queue");
      const pl = document.getElementById("mail-pane-logs");
      if (pq) pq.style.display = mailTab === "queue" ? "flex" : "none";
      if (pl) pl.style.display = mailTab === "logs" ? "block" : "none";
      if (mailTab === "logs") loadMailLogs();
      else loadMailStatus();
    });
  });

  checkMailAvailability();
}

export async function checkMailAvailability() {
  try {
    const res = await fetch(apiUrl("/api/mail/status"), { headers: apiHeaders() });
    const data = res.ok ? await res.json() : { installed: false };
    const installed = Boolean(data.installed);
    document
      .querySelectorAll('[data-open="win-mail"], [data-dock="win-mail"], .cp-open-win[data-win="win-mail"]')
      .forEach((el) => {
        el.style.display = installed ? "" : "none";
      });
    if (!installed && document.getElementById("win-mail")?.style.display !== "none") {
      closeWindow("win-mail");
    }
    return data;
  } catch {
    document
      .querySelectorAll('[data-open="win-mail"], [data-dock="win-mail"], .cp-open-win[data-win="win-mail"]')
      .forEach((el) => {
        el.style.display = "none";
      });
    if (document.getElementById("win-mail")?.style.display !== "none") {
      closeWindow("win-mail");
    }
    return { installed: false };
  }
}

export async function loadMailStatus() {
  const svcBar = document.getElementById("mail-services-bar");
  const tbody = document.getElementById("mail-queue-body");
  if (!tbody) return;

  const data = await checkMailAvailability();
  if (!data.installed) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty">Postfix / Dovecot bu sunucuda kurulu değil.</td></tr>`;
    return;
  }
  if (svcBar) {
    const svcs = data.services || {};
    svcBar.innerHTML = Object.entries(svcs)
      .map(([k, v]) => `<span class="port-badge ${v === "active" ? "loc" : "pub"}">${escapeHtml(k)}: ${escapeHtml(v)}</span>`)
      .join("");
  }
  const q = data.queue || [];
  if (q.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty">Mail kuyruğu boş.</td></tr>`;
    return;
  }
  tbody.innerHTML = "";
  for (const item of q) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><code>${escapeHtml(item.queueId)}</code></td>
      <td>${escapeHtml(item.sender || "-")}</td>
      <td>${escapeHtml(item.recipient || "-")}</td>
      <td>${formatBytes(item.size || 0)}</td>
      <td style="max-width:180px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.reason || "-")}</td>
      <td style="text-align:right;"><button class="btn btn-sm btn-danger mail-del-btn" data-id="${escapeHtml(item.queueId)}" style="padding:1px 6px;">Sil</button></td>
    `;
    tr.querySelector(".mail-del-btn")?.addEventListener("click", async () => {
      if (!confirm(`${item.queueId} kuyruktan silinsin mi?`)) return;
      const r = await fetch(apiUrl("/api/mail/queue"), {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ action: "delete", queueId: item.queueId }),
      });
      if (!r.ok) showNotification("Silinemedi", "error");
      else {
        showNotification("Mail kuyruktan silindi.", "info");
        loadMailStatus();
      }
    });
    tbody.appendChild(tr);
  }
}

export async function loadMailLogs() {
  const pre = document.getElementById("mail-logs-pre");
  if (!pre) return;
  try {
    const res = await fetch(apiUrl("/api/mail/logs"), { headers: apiHeaders() });
    const data = await res.json().catch(() => ({}));
    pre.textContent = (data.lines || []).join("\n") || "-";
    pre.scrollTop = pre.scrollHeight;
  } catch {
    pre.textContent = "-";
  }
}
