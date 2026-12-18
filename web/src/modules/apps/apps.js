// ============================================================
// Module: Apps & Package Manager (apt / apk)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiJson } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { escapeHtml } from "../../core/state.js";

let currentAppsTab = "installed";
let appsData = { manager: "-", installed: [], upgradable: [], updateCount: 0 };

export function initAppsModule() {
  const toolbar = createToolbar({
    groups: [
      {
        id: "apps-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Kurulu Paketler", i18n: "appsTabInstalled", dataset: { appstab: "installed" } },
          { type: "button", id: "tab-apps-updates", className: "tab", text: "Güncellemeler (0)", dataset: { appstab: "updates" } },
        ],
      },
      {
        items: [
          { type: "input", id: "apps-filter", className: "fm-filter", placeholder: "Paket ara...", i18nPlaceholder: "appsFilterPlaceholder" },
          { type: "button", id: "btn-apps-update", className: "btn btn-sm", text: "↻ Güncelleme Kontrolü", i18n: "appsUpdateBtn", onClick: runAppsUpdate },
          { type: "button", id: "btn-apps-upgrade", className: "btn btn-primary btn-sm", text: "⬆ Yükselt", i18n: "appsUpgradeBtn", onClick: runAppsUpgrade },
        ],
      },
    ],
  });

  const statusbar = document.createElement("div");
  statusbar.className = "files-statusbar";
  statusbar.innerHTML = `<span id="apps-status-left">-</span><span id="apps-status-right"></span>`;

  const body = `
    <div id="apps-cmd-out" class="diag-pre" style="display:none;max-height:130px;margin:8px 10px 0;"></div>
    <div class="table-wrap" style="padding:0 10px;">
      <table class="file-table">
        <thead>
          <tr>
            <th data-i18n="colName">Ad</th>
            <th data-i18n="appsColVersion">Sürüm</th>
            <th id="apps-col-third" data-i18n="appsColSummary">Açıklama</th>
          </tr>
        </thead>
        <tbody id="apps-tbody">
          <tr><td colspan="3" class="empty">-</td></tr>
        </tbody>
      </table>
    </div>
  `;

  createOsWindow({
    id: "win-apps",
    title: "Apps & Paket Yöneticisi",
    titleI18n: "appsTitle",
    geometry: { top: 64, left: 180, width: 700, height: 490 },
    toolbar,
    body,
    statusbar,
    onOpen: () => refreshApps(),
  });

  document.querySelectorAll("[data-appstab]").forEach((btn) => {
    btn.onclick = () => {
      currentAppsTab = btn.dataset.appstab;
      document.querySelectorAll("[data-appstab]").forEach((b) => b.classList.toggle("active", b.dataset.appstab === currentAppsTab));
      renderAppsTable();
    };
  });

  document.getElementById("apps-filter").oninput = renderAppsTable;
}

export async function refreshApps() {
  const tbody = document.getElementById("apps-tbody");
  if (tbody) tbody.innerHTML = `<tr><td colspan="3" class="empty">${t("loading")}</td></tr>`;

  const { ok, data } = await apiJson("/api/apps/list");
  if (!ok) return;
  appsData = {
    manager: data.manager || "-",
    installed: data.installed || [],
    upgradable: data.upgradable || [],
    updateCount: data.updateCount || 0,
  };

  document.getElementById("tab-apps-updates").textContent = `${t("appsTabUpdates")} (${appsData.updateCount})`;
  document.getElementById("apps-status-left").textContent =
    `${appsData.manager.toUpperCase()} • ${appsData.installed.length} ${t("appsInstalledWord")}`;
  const rightEl = document.getElementById("apps-status-right");
  rightEl.textContent =
    appsData.updateCount > 0
      ? `${appsData.updateCount} ${t("appsUpdatesReady")}`
      : t("appsUpToDate");
  rightEl.style.color = appsData.updateCount > 0 ? "#d29922" : "#3fb950";

  renderAppsTable();
}

function renderAppsTable() {
  const tbody = document.getElementById("apps-tbody");
  const thirdCol = document.getElementById("apps-col-third");
  const q = (document.getElementById("apps-filter").value || "").trim().toLowerCase();

  if (currentAppsTab === "updates") {
    thirdCol.textContent = t("appsColNewVersion");
    const list = appsData.upgradable.filter((p) => !q || p.name.toLowerCase().includes(q));
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" class="empty">${t("appsUpToDate")}</td></tr>`;
      return;
    }
    tbody.innerHTML = "";
    for (const p of list) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${escapeHtml(p.name)}</td>
        <td><span class="perm-badge">${escapeHtml(p.version || "-")}</span></td>
        <td><span class="perm-badge" style="color:#3fb950;">${escapeHtml(p.newVersion || "-")}</span></td>
      `;
      tbody.appendChild(tr);
    }
    return;
  }

  thirdCol.textContent = t("appsColSummary");
  const list = appsData.installed.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.summary || "").toLowerCase().includes(q));
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" class="empty">-</td></tr>`;
    return;
  }
  tbody.innerHTML = "";
  for (const p of list.slice(0, 300)) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(p.name)}</td>
      <td><span class="perm-badge">${escapeHtml(p.version || "-")}</span></td>
      <td style="color:var(--muted);">${escapeHtml(p.summary || "")}</td>
    `;
    tbody.appendChild(tr);
  }
}

async function runAppsUpdate() {
  const outEl = document.getElementById("apps-cmd-out");
  const btn = document.getElementById("btn-apps-update");
  btn.disabled = true;
  outEl.style.display = "block";
  outEl.textContent = "Running package index update...";
  const { ok, data } = await apiJson("/api/apps/update", {});
  btn.disabled = false;
  await refreshApps();
  const summary = ok
    ? `\n\n✓ ${appsData.updateCount > 0 ? `${appsData.updateCount} ${t("appsUpdatesReady")}` : t("appsUpToDate")}`
    : `\n\n✗ ${data.error || "Update failed"}`;
  outEl.textContent = `${ok ? (data.output || "Update complete.") : (data.error || "Update failed")}${summary}`;
  outEl.scrollTop = outEl.scrollHeight;
  if (ok && appsData.updateCount > 0) {
    currentAppsTab = "updates";
    document.querySelectorAll("[data-appstab]").forEach((b) => b.classList.toggle("active", b.dataset.appstab === "updates"));
    renderAppsTable();
  }
}

async function runAppsUpgrade() {
  if (!confirm(t("appsUpgradeConfirm"))) return;
  const outEl = document.getElementById("apps-cmd-out");
  const btn = document.getElementById("btn-apps-upgrade");
  btn.disabled = true;
  outEl.style.display = "block";
  outEl.textContent = "Upgrading packages...";
  const { ok, data } = await apiJson("/api/apps/upgrade", {});
  btn.disabled = false;
  await refreshApps();
  const summary = ok ? `\n\n✓ ${t("appsUpToDate")}` : `\n\n✗ ${data.error || "Upgrade failed"}`;
  outEl.textContent = `${ok ? (data.output || "Upgrade complete.") : (data.error || "Upgrade failed")}${summary}`;
  outEl.scrollTop = outEl.scrollHeight;
}
