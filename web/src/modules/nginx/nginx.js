// ============================================================
// Module: Nginx Manager (Domains/Ports, Config & Logs)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiJson } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { escapeHtml } from "../../core/state.js";
import { openWindow, closeWindow } from "../../core/windowManager.js";
import { navigateInternalBrowser } from "../browser/browser.js";
import { createFileManagerWindow } from "../files/files.js";

let currentNgxTab = "routes";
let currentNgxSitePath = "";

export function initNginxModule() {
  const toolbar = createToolbar({
    groups: [
      {
        id: "ngx-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Domainler & Portlar", i18n: "ngxTabRoutes", dataset: { ngxtab: "routes" } },
          { type: "button", className: "tab", text: "Siteler / Config", i18n: "ngxTabConfig", dataset: { ngxtab: "config" } },
          { type: "button", className: "tab", text: "Hata Logu", i18n: "ngxTabError", dataset: { ngxtab: "error" } },
          { type: "button", className: "tab", text: "Erişim Logu", i18n: "ngxTabAccess", dataset: { ngxtab: "access" } },
        ],
      },
      {
        items: [
          { type: "span", id: "ngx-status-pill", className: "perm-badge", text: "-" },
          { type: "button", id: "btn-ngx-reload", className: "btn btn-sm", text: "↻ Yenile", i18n: "ngxReloadBtn", onClick: reloadNginx },
          { type: "button", id: "btn-ngx-refresh", className: "btn btn-sm", text: "↻", onClick: refreshNginxWindow },
        ],
      },
    ],
  });

  const body = `
    <div class="monitor-body">
      <div id="ngx-pane-routes" class="mon-pane" style="flex:1;min-height:0;gap:6px;">
        <input id="ngx-routes-filter" class="fm-filter" type="text" style="width:100%;" placeholder="Domain, port veya site ara..." />
        <div id="ngx-routes-list" style="overflow:auto;display:flex;flex-direction:column;gap:6px;flex:1;"></div>
      </div>

      <div id="ngx-pane-config" class="mon-pane" style="display:none;flex:1;min-height:0;">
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
    geometry: { top: 68, left: 210, width: 740, height: 510 },
    toolbar,
    body,
    onOpen: () => refreshNginxWindow(),
  });

  document.querySelectorAll("[data-ngxtab]").forEach((btn) => {
    btn.onclick = () => switchNgxTab(btn.dataset.ngxtab);
  });

  document.getElementById("ngx-routes-filter").oninput = () => renderNginxRoutes(lastRoutes);
  document.getElementById("ngx-site-select").onchange = (e) => loadNginxSite(e.target.value);
  document.getElementById("btn-ngx-save").onclick = saveNginxSite;
  document.getElementById("ngx-log-filter").oninput = () => loadNginxLogs(currentNgxTab);

  checkNginxAvailability();
}

function switchNgxTab(tab) {
  currentNgxTab = tab;
  document.querySelectorAll("[data-ngxtab]").forEach((b) => b.classList.toggle("active", b.dataset.ngxtab === tab));
  document.getElementById("ngx-pane-routes").style.display = tab === "routes" ? "flex" : "none";
  document.getElementById("ngx-pane-config").style.display = tab === "config" ? "flex" : "none";
  document.getElementById("ngx-pane-logs").style.display = tab === "error" || tab === "access" ? "flex" : "none";
  if (tab === "error" || tab === "access") loadNginxLogs(tab);
}

export async function checkNginxAvailability() {
  const icon = document.getElementById("icon-nginx");
  const dock = document.getElementById("dock-nginx");
  try {
    const { ok, data } = await apiJson("/api/nginx/status");
    const installed = Boolean(ok && data.installed);
    if (icon) icon.style.display = installed ? "flex" : "none";
    if (dock) dock.style.display = installed ? "flex" : "none";
    if (!installed && document.getElementById("win-nginx")?.style.display !== "none") closeWindow("win-nginx");
    return installed ? data : null;
  } catch {
    if (icon) icon.style.display = "none";
    if (dock) dock.style.display = "none";
    if (document.getElementById("win-nginx")?.style.display !== "none") closeWindow("win-nginx");
    return null;
  }
}

let lastRoutes = [];

export async function refreshNginxWindow() {
  const status = await checkNginxAvailability();
  const pill = document.getElementById("ngx-status-pill");
  if (!status) {
    if (pill) pill.textContent = "Not Installed";
    return;
  }
  pill.textContent = status.active ? "RUNNING" : "STOPPED";
  pill.style.color = status.active ? "#3fb950" : "#f85149";

  lastRoutes = status.routes || [];
  renderNginxRoutes(lastRoutes);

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
  if (currentNgxTab === "error" || currentNgxTab === "access") {
    await loadNginxLogs(currentNgxTab);
  }
}

function renderNginxRoutes(routes) {
  const list = document.getElementById("ngx-routes-list");
  if (!list) return;
  const q = (document.getElementById("ngx-routes-filter")?.value || "").trim().toLowerCase();
  const filtered = (routes || []).filter((r) => {
    if (!q) return true;
    const hay = `${r.site} ${(r.domains || []).join(" ")} ${(r.upstreams || []).join(" ")} ${(r.roots || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  list.innerHTML = "";
  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty">${t("ngxNoRoutes")}</div>`;
    return;
  }

  for (const r of filtered) {
    const domains = (r.domains || []).length ? r.domains.join(", ") : r.site;
    const listens = (r.listens || []).join(", ");
    const upstreams = r.upstreams || [];
    const roots = r.roots || [];

    const row = document.createElement("div");
    row.className = "acc-row";
    row.style.alignItems = "flex-start";

    const left = document.createElement("div");
    left.style.flex = "1";
    left.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <span style="color:${r.enabled ? "#3fb950" : "var(--muted)"};">${r.enabled ? "●" : "○"}</span>
        <span>${escapeHtml(domains)}</span>
        ${listens ? `<span class="perm-badge">${escapeHtml(listens)}</span>` : ""}
        ${upstreams.length ? `<span class="perm-badge" style="color:${r.up ? "#3fb950" : "#f85149"};">${r.up ? "UP" : "DOWN"}</span>` : ""}
      </div>
      <div class="acc-row-meta" style="margin-top:3px;">
        ${escapeHtml(r.site)}${upstreams.length ? ` → <code>${escapeHtml(upstreams.join(", "))}</code>` : ""}${roots.length ? ` → <code>${escapeHtml(roots.join(", "))}</code>` : ""}
      </div>
    `;

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.gap = "5px";
    actions.style.flexShrink = "0";

    for (const u of upstreams) {
      const m = u.match(/:(\d{1,5})/);
      if (m) {
        const openBr = document.createElement("button");
        openBr.className = "btn btn-sm";
        openBr.textContent = `🌐 :${m[1]}`;
        openBr.onclick = () => {
          openWindow("win-browser");
          navigateInternalBrowser(`localhost:${m[1]}/`);
        };
        actions.appendChild(openBr);
      }
    }
    if (roots.length) {
      const openDir = document.createElement("button");
      openDir.className = "btn btn-sm";
      openDir.textContent = "📁";
      openDir.title = roots[0];
      openDir.onclick = () => createFileManagerWindow(roots[0]);
      actions.appendChild(openDir);
    }

    const cfgBtn = document.createElement("button");
    cfgBtn.className = "btn btn-sm";
    cfgBtn.textContent = "Config";
    cfgBtn.onclick = async () => {
      document.getElementById("ngx-site-select").value = r.path;
      await loadNginxSite(r.path);
      switchNgxTab("config");
    };
    actions.appendChild(cfgBtn);

    row.append(left, actions);
    list.appendChild(row);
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
