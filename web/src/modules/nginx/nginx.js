// ============================================================
// Module: Nginx Manager (Auto-detected on Host, Config & Logs)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiJson } from "../../core/api.js";
import { t } from "../../core/i18n.js";

let currentNgxTab = "config";
let currentNgxSitePath = "";

export function initNginxModule() {
  const toolbar = createToolbar({
    groups: [
      {
        id: "ngx-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Siteler / Config", i18n: "ngxTabConfig", dataset: { ngxtab: "config" } },
          { type: "button", className: "tab", text: "Error Log", dataset: { ngxtab: "error" } },
          { type: "button", className: "tab", text: "Access Log", dataset: { ngxtab: "access" } },
        ],
      },
      {
        items: [
          { type: "span", id: "ngx-status-pill", className: "perm-badge", text: "-" },
          { type: "button", id: "btn-ngx-reload", className: "btn btn-sm", text: "↻ Reload", onClick: reloadNginx },
          { type: "button", id: "btn-ngx-refresh", className: "btn btn-sm", text: "↻", onClick: refreshNginxWindow },
        ],
      },
    ],
  });

  const body = `
    <div class="monitor-body">
      <div id="ngx-pane-config" class="mon-pane" style="flex:1;min-height:0;">
        <div style="display:flex;gap:8px;align-items:center;">
          <select id="ngx-site-select" class="modal-input" style="flex:1;"></select>
          <button id="btn-ngx-save" class="btn btn-primary btn-sm" data-i18n="ngxSaveTestBtn">nginx -t & Kaydet</button>
        </div>
        <textarea id="ngx-config-editor" class="code-editor" style="flex:1;min-height:220px;border:1px solid var(--border);border-radius:7px;background:#0d1017;padding:10px;" spellcheck="false"></textarea>
        <div id="ngx-feedback" class="subtitle-inline">-</div>
      </div>

      <div id="ngx-pane-logs" class="mon-pane" style="display:none;flex:1;min-height:0;">
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="ngx-log-filter" class="fm-filter" type="text" style="flex:1;" placeholder="Loglarda ara..." />
          <span id="ngx-log-src" class="subtitle-inline">-</span>
        </div>
        <div id="ngx-log-output" class="log-output" style="flex:1;min-height:220px;"></div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-nginx",
    title: "Nginx Yönetimi",
    titleI18n: "nginxTitle",
    geometry: { top: 68, left: 210, width: 700, height: 500 },
    toolbar,
    body,
    onOpen: () => refreshNginxWindow(),
  });

  document.querySelectorAll("[data-ngxtab]").forEach((btn) => {
    btn.onclick = () => {
      currentNgxTab = btn.dataset.ngxtab;
      document.querySelectorAll("[data-ngxtab]").forEach((b) => b.classList.toggle("active", b.dataset.ngxtab === currentNgxTab));
      document.getElementById("ngx-pane-config").style.display = currentNgxTab === "config" ? "flex" : "none";
      document.getElementById("ngx-pane-logs").style.display = currentNgxTab !== "config" ? "flex" : "none";
      if (currentNgxTab !== "config") loadNginxLogs(currentNgxTab);
    };
  });

  document.getElementById("ngx-site-select").onchange = (e) => loadNginxSite(e.target.value);
  document.getElementById("btn-ngx-save").onclick = saveNginxSite;
  document.getElementById("ngx-log-filter").oninput = () => loadNginxLogs(currentNgxTab);

  checkNginxAvailability();
}

export async function checkNginxAvailability() {
  const icon = document.getElementById("icon-nginx");
  const dock = document.getElementById("dock-nginx");
  try {
    const { ok, data } = await apiJson("/api/nginx/status");
    const installed = Boolean(ok && data.installed);
    if (icon) icon.style.display = installed ? "flex" : "none";
    if (dock) dock.style.display = installed ? "flex" : "none";
    return installed ? data : null;
  } catch {
    if (icon) icon.style.display = "none";
    if (dock) dock.style.display = "none";
    return null;
  }
}

export async function refreshNginxWindow() {
  const status = await checkNginxAvailability();
  const pill = document.getElementById("ngx-status-pill");
  if (!status) {
    if (pill) pill.textContent = "Not Installed";
    return;
  }
  pill.textContent = status.active ? "RUNNING" : "STOPPED";
  pill.style.color = status.active ? "#3fb950" : "#f85149";

  const sel = document.getElementById("ngx-site-select");
  sel.innerHTML = "";
  for (const s of status.sites || []) {
    const opt = document.createElement("option");
    opt.value = s.path;
    opt.textContent = `${s.enabled ? "●" : "○"} ${s.name} (${s.path})`;
    sel.appendChild(opt);
  }
  if ((status.sites || []).length > 0) {
    const target = currentNgxSitePath && status.sites.some((s) => s.path === currentNgxSitePath)
      ? currentNgxSitePath
      : status.sites[0].path;
    sel.value = target;
    await loadNginxSite(target);
  }
  if (currentNgxTab !== "config") {
    await loadNginxLogs(currentNgxTab);
  }
}

async function loadNginxSite(path) {
  currentNgxSitePath = path;
  const { ok, data } = await apiJson(`/api/nginx/site?path=${encodeURIComponent(path)}`);
  document.getElementById("ngx-config-editor").value = ok ? (data.content || "") : (data.error || "Error");
  document.getElementById("ngx-feedback").textContent = path;
  document.getElementById("ngx-feedback").style.color = "var(--muted)";
}

async function saveNginxSite() {
  if (!currentNgxSitePath) return;
  const fb = document.getElementById("ngx-feedback");
  const content = document.getElementById("ngx-config-editor").value;
  const { ok, data } = await apiJson("/api/nginx/save", { path: currentNgxSitePath, content });
  if (!ok) {
    fb.textContent = data.error || "nginx -t failed";
    fb.style.color = "#f85149";
    return;
  }
  fb.textContent = `✓ ${t("savedTag")} (nginx -t OK)`;
  fb.style.color = "#3fb950";
}

async function reloadNginx() {
  const fb = document.getElementById("ngx-feedback");
  const { ok, data } = await apiJson("/api/nginx/reload", {});
  fb.textContent = ok ? "✓ Nginx reloaded" : (data.error || "Reload failed");
  fb.style.color = ok ? "#3fb950" : "#f85149";
}

let cachedNgxLogs = [];
async function loadNginxLogs(type) {
  const { data } = await apiJson(`/api/nginx/logs?type=${encodeURIComponent(type)}`);
  document.getElementById("ngx-log-src").textContent = data.source || "-";
  cachedNgxLogs = data.lines || [];
  const q = document.getElementById("ngx-log-filter").value.trim().toLowerCase();
  const out = document.getElementById("ngx-log-output");
  out.innerHTML = "";
  for (const line of cachedNgxLogs.filter((l) => l && (!q || l.toLowerCase().includes(q)))) {
    const div = document.createElement("div");
    let cls = "log-line";
    const lower = line.toLowerCase();
    if (lower.includes("error") || lower.includes("crit") || lower.includes("emerg") || lower.includes(" 500 ") || lower.includes(" 502 ")) cls += " log-err";
    else if (lower.includes("warn") || lower.includes(" 404 ")) cls += " log-warn";
    div.className = cls;
    div.textContent = line;
    out.appendChild(div);
  }
  out.scrollTop = out.scrollHeight;
}
