// ============================================================
// Module: Live Log Viewer
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { escapeHtml, formatBytes } from "../../core/state.js";
import { openWindow } from "../../core/windowManager.js";

let logLiveTimer = null;
let currentLogSource = "";
let currentLogRaw = "";

export function initLogsModule() {
  const toolbar = createToolbar({
    groups: [
      {
        flex: "1",
        items: [
          { type: "select", id: "log-source-select", className: "modal-input", flex: "0 1 250px" },
          { type: "input", id: "log-custom-path", className: "modal-input", placeholder: "/var/log/...", flex: "0 1 170px" },
          {
            type: "button",
            id: "btn-log-load",
            className: "btn btn-sm",
            text: "Aç",
            i18n: "loadBtn",
            onClick: () => {
              const custom = document.getElementById("log-custom-path").value.trim();
              currentLogSource = custom || document.getElementById("log-source-select").value;
              fetchLogTail();
            },
          },
        ],
      },
      {
        items: [
          { type: "input", id: "log-filter-input", className: "fm-filter", placeholder: "Loglarda filtrele...", i18nPlaceholder: "logFilterPlaceholder" },
          { type: "button", id: "btn-log-live", className: "btn btn-primary btn-sm", text: "▶ Canlı", onClick: () => toggleLogLive() },
          { type: "button", id: "btn-log-refresh", className: "btn btn-sm", text: "↻", onClick: fetchLogTail },
        ],
      },
    ],
  });

  const statusbar = document.createElement("div");
  statusbar.className = "files-statusbar";
  statusbar.innerHTML = `<span id="log-status-left">-</span><span id="log-status-right"></span>`;

  createOsWindow({
    id: "win-logs",
    title: "Log İzleyici",
    titleI18n: "logsTitle",
    geometry: { top: 66, left: 170, width: 700, height: 480 },
    toolbar,
    body: `<div id="log-output" class="log-output"></div>`,
    statusbar,
    onOpen: () => loadLogSources(),
  });

  document.getElementById("log-source-select").onchange = (e) => {
    currentLogSource = e.target.value;
    document.getElementById("log-custom-path").value = "";
    fetchLogTail();
  };
  document.getElementById("log-filter-input").oninput = renderLogLines;
  toggleLogLive(false);
}

export async function loadLogSources() {
  const sel = document.getElementById("log-source-select");
  try {
    const res = await fetch(apiUrl("/api/logs/sources"));
    const data = await res.json();
    const sources = data.sources || [];
    sel.innerHTML = "";
    const auditOpt = document.createElement("option");
    auditOpt.value = "__audit__";
    auditOpt.textContent = "🕵️ İşlem Geçmişi (Audit Log)";
    sel.appendChild(auditOpt);
    const sysAuthOpt = document.createElement("option");
    sysAuthOpt.value = "__sysauth__";
    sysAuthOpt.textContent = "🛡️ Sistem & Yetki Denetimi (Auth / Sudo)";
    sel.appendChild(sysAuthOpt);
    for (const s of sources) {
      const opt = document.createElement("option");
      opt.value = s.path;
      opt.textContent = s.size ? `${s.label} (${formatBytes(s.size)})` : s.label;
      sel.appendChild(opt);
    }
    if (!currentLogSource) {
      currentLogSource = sources.length > 0 ? sources[0].path : "__audit__";
      sel.value = currentLogSource;
      fetchLogTail();
    }
  } catch {}
}

export async function fetchLogTail() {
  if (!currentLogSource) return;
  try {
    if (currentLogSource === "__audit__") {
      const res = await fetch(apiUrl("/api/audit/logs"), { headers: apiHeaders() });
      const data = await res.json();
      if (!res.ok) {
        document.getElementById("log-output").innerHTML = `<div class="log-line log-err">${escapeHtml(data.error || "Error")}</div>`;
        return;
      }
      currentLogRaw = (data.lines || []).join("\n");
      renderLogLines();
      document.getElementById("log-status-left").textContent = data.source || "audit_logs";
      return;
    }
    if (currentLogSource === "__sysauth__") {
      const res = await fetch(apiUrl("/api/logs/system-auth"), { headers: apiHeaders() });
      const data = await res.json();
      if (!res.ok) {
        document.getElementById("log-output").innerHTML = `<div class="log-line log-err">${escapeHtml(data.error || "Error")}</div>`;
        return;
      }
      currentLogRaw = (data.lines || []).join("\n");
      renderLogLines();
      document.getElementById("log-status-left").textContent = "system_auth (journalctl / auth.log)";
      return;
    }
    const res = await fetch(apiUrl(`/api/logs/tail?source=${encodeURIComponent(currentLogSource)}&lines=200`), { headers: apiHeaders() });
    const data = await res.json();
    if (!res.ok) {
      document.getElementById("log-output").innerHTML = `<div class="log-line log-err">${escapeHtml(data.error || "Error")}</div>`;
      return;
    }
    currentLogRaw = data.content || "";
    renderLogLines();
    document.getElementById("log-status-left").textContent = currentLogSource;
  } catch {}
}

function renderLogLines() {
  const out = document.getElementById("log-output");
  const q = document.getElementById("log-filter-input").value.trim().toLowerCase();
  const lines = currentLogRaw.split("\n").filter((l) => !q || l.toLowerCase().includes(q));
  out.innerHTML = "";
  for (const line of lines) {
    const div = document.createElement("div");
    const lower = line.toLowerCase();
    let cls = "log-line";
    if (lower.includes("error") || lower.includes("err") || lower.includes("fail") || lower.includes("crit") || lower.includes("fatal")) {
      cls += " log-err";
    } else if (lower.includes("warn")) {
      cls += " log-warn";
    }
    div.className = cls;
    div.textContent = line;
    out.appendChild(div);
  }
  out.scrollTop = out.scrollHeight;
  document.getElementById("log-status-right").textContent = `${lines.length} satır`;
}

export function toggleLogLive(force) {
  const active = typeof force === "boolean" ? force : !logLiveTimer;
  clearInterval(logLiveTimer);
  logLiveTimer = null;
  const btn = document.getElementById("btn-log-live");
  if (!btn) return;
  if (active) {
    logLiveTimer = setInterval(fetchLogTail, 2000);
    btn.textContent = t("logLiveOn");
    btn.classList.add("btn-primary");
  } else {
    btn.textContent = t("logLiveOff");
    btn.classList.remove("btn-primary");
  }
}

export function openLogSourceInViewer(path) {
  openWindow("win-logs");
  currentLogSource = path;
  document.getElementById("log-custom-path").value = path;
  fetchLogTail();
}
