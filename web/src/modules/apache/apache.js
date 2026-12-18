// ============================================================
// Module: Apache2 Manager (VirtualHosts, Config & Logs)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiJson } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { escapeHtml } from "../../core/state.js";
import { openWindow, closeWindow } from "../../core/windowManager.js";
import { navigateInternalBrowser } from "../browser/browser.js";
import { createFileManagerWindow } from "../files/files.js";

let currentApTab = "routes";
let currentApSitePath = "";
let lastApRoutes = [];

export function initApacheModule() {
  const toolbar = createToolbar({
    groups: [
      {
        id: "ap-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Domainler & Portlar", i18n: "ngxTabRoutes", dataset: { aptab: "routes" } },
          { type: "button", className: "tab", text: "Siteler / Config", i18n: "ngxTabConfig", dataset: { aptab: "config" } },
          { type: "button", className: "tab", text: "Hata Logu", i18n: "ngxTabError", dataset: { aptab: "error" } },
          { type: "button", className: "tab", text: "Erişim Logu", i18n: "ngxTabAccess", dataset: { aptab: "access" } },
        ],
      },
      {
        items: [
          { type: "span", id: "ap-status-pill", className: "perm-badge", text: "-" },
          { type: "button", id: "btn-ap-reload", className: "btn btn-sm", text: "↻ Reload", i18n: "ngxReloadBtn", onClick: reloadApache },
          { type: "button", id: "btn-ap-refresh", className: "btn btn-sm", text: "↻", onClick: refreshApacheWindow },
        ],
      },
    ],
  });

  const body = `
    <div class="monitor-body">
      <div id="ap-pane-routes" class="mon-pane" style="flex:1;min-height:0;gap:6px;">
        <input id="ap-routes-filter" class="fm-filter" type="text" style="width:100%;" placeholder="Domain, port veya site ara..." />
        <div id="ap-routes-list" style="overflow:auto;display:flex;flex-direction:column;gap:6px;flex:1;"></div>
      </div>

      <div id="ap-pane-config" class="mon-pane" style="display:none;flex:1;min-height:0;">
        <div style="display:flex;gap:8px;align-items:center;">
          <select id="ap-site-select" class="modal-input" style="flex:1;"></select>
          <button id="btn-ap-save" class="btn btn-primary btn-sm" data-i18n="apSaveTestBtn">apache2ctl -t & Kaydet</button>
        </div>
        <textarea id="ap-config-editor" class="code-editor" style="flex:1;min-height:220px;border:1px solid var(--border);border-radius:7px;background:#0d1017;padding:10px;" spellcheck="false"></textarea>
        <div id="ap-feedback" class="subtitle-inline">-</div>
      </div>

      <div id="ap-pane-logs" class="mon-pane" style="display:none;flex:1;min-height:0;">
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="ap-log-filter" class="fm-filter" type="text" style="flex:1;" placeholder="Loglarda ara..." />
          <span id="ap-log-src" class="subtitle-inline">-</span>
        </div>
        <div id="ap-log-output" class="log-output" style="flex:1;min-height:220px;"></div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-apache",
    title: "Apache2 Yönetimi",
    titleI18n: "apacheTitle",
    geometry: { top: 74, left: 220, width: 740, height: 510 },
    toolbar,
    body,
    onOpen: () => refreshApacheWindow(),
  });

  document.querySelectorAll("[data-aptab]").forEach((btn) => {
    btn.onclick = () => switchApTab(btn.dataset.aptab);
  });

  document.getElementById("ap-routes-filter").oninput = () => renderApacheRoutes(lastApRoutes);
  document.getElementById("ap-site-select").onchange = (e) => loadApacheSite(e.target.value);
  document.getElementById("btn-ap-save").onclick = saveApacheSite;
  document.getElementById("ap-log-filter").oninput = () => loadApacheLogs(currentApTab);

  checkApacheAvailability();
}

function switchApTab(tab) {
  currentApTab = tab;
  document.querySelectorAll("[data-aptab]").forEach((b) => b.classList.toggle("active", b.dataset.aptab === tab));
  document.getElementById("ap-pane-routes").style.display = tab === "routes" ? "flex" : "none";
  document.getElementById("ap-pane-config").style.display = tab === "config" ? "flex" : "none";
  document.getElementById("ap-pane-logs").style.display = tab === "error" || tab === "access" ? "flex" : "none";
  if (tab === "error" || tab === "access") loadApacheLogs(tab);
}

export async function checkApacheAvailability() {
  const icon = document.getElementById("icon-apache");
  const dock = document.getElementById("dock-apache");
  try {
    const { ok, data } = await apiJson("/api/apache/status");
    const show = ok && Boolean(data.installed);
    if (icon) icon.style.display = show ? "flex" : "none";
    if (dock) dock.style.display = show ? "flex" : "none";
    if (!show && document.getElementById("win-apache")?.style.display !== "none") closeWindow("win-apache");
    return show ? data : null;
  } catch {
    if (icon) icon.style.display = "none";
    if (dock) dock.style.display = "none";
    if (document.getElementById("win-apache")?.style.display !== "none") closeWindow("win-apache");
    return null;
  }
}

export async function refreshApacheWindow() {
  const status = await checkApacheAvailability();
  const pill = document.getElementById("ap-status-pill");
  if (!status) {
    pill.textContent = "NOT INSTALLED";
    pill.style.color = "#8b949e";
    return;
  }
  pill.textContent = status.active ? "RUNNING" : "STOPPED";
  pill.style.color = status.active ? "#3fb950" : "#f85149";

  lastApRoutes = status.routes || [];
  renderApacheRoutes(lastApRoutes);

  const sel = document.getElementById("ap-site-select");
  sel.innerHTML = "";
  for (const s of status.sites || []) {
    const opt = document.createElement("option");
    opt.value = s.path;
    opt.textContent = `${s.enabled ? "●" : "○"} ${s.name} (${s.path})`;
    sel.appendChild(opt);
  }
  if ((status.sites || []).length > 0) {
    const target = currentApSitePath && status.sites.some((s) => s.path === currentApSitePath)
      ? currentApSitePath
      : status.sites[0].path;
    sel.value = target;
    await loadApacheSite(target);
  }
  if (currentApTab === "error" || currentApTab === "access") {
    await loadApacheLogs(currentApTab);
  }
}

function renderApacheRoutes(routes) {
  const list = document.getElementById("ap-routes-list");
  if (!list) return;
  const q = (document.getElementById("ap-routes-filter")?.value || "").trim().toLowerCase();
  const filtered = (routes || []).filter((r) => {
    if (!q) return true;
    const hay = `${r.site} ${(r.domains || []).join(" ")} ${(r.upstreams || []).join(" ")} ${(r.roots || []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  list.innerHTML = "";
  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty">${t("apNoRoutes")}</div>`;
    return;
  }

  for (const r of filtered) {
    const domains = (r.domains || []).length ? r.domains.join(", ") : r.site;
    const listens = (r.listens || []).join(", ");
    const upstreams = r.upstreams || [];
    const roots = r.roots || [];

    const card = document.createElement("div");
    card.className = "monitor-card";
    card.style.padding = "10px 12px";

    const upstreamHtml = upstreams.map((u) => {
      const m = u.match(/:(\d+)/);
      const portBtn = m ? `<button class="btn btn-sm ap-open-port" data-port="${m[1]}" style="padding:1px 7px;margin-left:6px;">🌐 :${m[1]}</button>` : "";
      return `<div style="display:flex;align-items:center;gap:4px;"><span style="color:#3fb950;">→</span> <code>${escapeHtml(u)}</code>${portBtn}</div>`;
    }).join("");

    const rootHtml = roots.map((rt) =>
      `<div style="display:flex;align-items:center;gap:6px;"><span style="color:#79c0ff;">📁</span> <code>${escapeHtml(rt)}</code> <button class="btn btn-sm ap-open-dir" data-dir="${escapeHtml(rt)}" style="padding:1px 7px;">Klasör</button></div>`
    ).join("");

    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
        <div style="font-size:13px;color:#e6edf3;">🌐 ${escapeHtml(domains)}</div>
        <div style="display:flex;align-items:center;gap:6px;">
          ${listens ? `<span class="subtitle-inline">${escapeHtml(listens)}</span>` : ""}
          <button class="btn btn-sm ap-edit-cfg" data-path="${escapeHtml(r.path)}" style="padding:2px 8px;">Config</button>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
        ${upstreamHtml}
        ${rootHtml}
        ${!upstreamHtml && !rootHtml ? `<span class="subtitle-inline">${escapeHtml(r.site)}</span>` : ""}
      </div>
    `;

    card.querySelectorAll(".ap-open-port").forEach((b) => {
      b.onclick = () => {
        openWindow("win-browser");
        navigateInternalBrowser(`localhost:${b.dataset.port}/`);
      };
    });
    card.querySelectorAll(".ap-open-dir").forEach((b) => {
      b.onclick = () => createFileManagerWindow(b.dataset.dir);
    });
    card.querySelector(".ap-edit-cfg").onclick = async () => {
      switchApTab("config");
      document.getElementById("ap-site-select").value = r.path;
      await loadApacheSite(r.path);
    };
    list.appendChild(card);
  }
}

async function loadApacheSite(path) {
  currentApSitePath = path;
  const fb = document.getElementById("ap-feedback");
  const { ok, data } = await apiJson(`/api/apache/site?path=${encodeURIComponent(path)}`);
  if (!ok) {
    fb.textContent = data.error || "Read error";
    fb.style.color = "#f85149";
    return;
  }
  document.getElementById("ap-config-editor").value = data.content || "";
  fb.textContent = path;
  fb.style.color = "#8b949e";
}

async function saveApacheSite() {
  const path = document.getElementById("ap-site-select").value;
  const content = document.getElementById("ap-config-editor").value;
  const fb = document.getElementById("ap-feedback");
  fb.textContent = t("loading");
  const { ok, data } = await apiJson("/api/apache/site", { path, content });
  fb.textContent = ok ? `✓ ${data.message || "Saved"}` : (data.error || "Syntax error");
  fb.style.color = ok ? "#3fb950" : "#f85149";
}

async function reloadApache() {
  const fb = document.getElementById("ap-feedback");
  const { ok, data } = await apiJson("/api/apache/reload", {});
  if (fb) {
    fb.textContent = ok ? `✓ ${data.message}` : (data.error || "Reload failed");
    fb.style.color = ok ? "#3fb950" : "#f85149";
  }
  await refreshApacheWindow();
}

async function loadApacheLogs(kind) {
  const out = document.getElementById("ap-log-output");
  const src = document.getElementById("ap-log-src");
  const q = (document.getElementById("ap-log-filter")?.value || "").trim().toLowerCase();
  const { ok, data } = await apiJson(`/api/apache/logs?kind=${encodeURIComponent(kind)}`);
  if (!ok) return;
  src.textContent = data.source || "-";
  const lines = (data.lines || []).filter((l) => !q || l.toLowerCase().includes(q));
  out.textContent = lines.join("\n") || "-";
}
