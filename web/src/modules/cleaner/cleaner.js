// ============================================================
// Module: Disk Cleaner & Space Analyzer
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiJson } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { escapeHtml, formatBytes } from "../../core/state.js";
import { createFileManagerWindow } from "../files/files.js";

let currentCleanerTab = "targets";
let scanData = { targets: [], largeDirs: [] };

export function initCleanerModule() {
  const toolbar = createToolbar({
    groups: [
      {
        id: "cleaner-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Temizlenebilir Alanlar", i18n: "cleanerTabTargets", dataset: { cleantab: "targets" } },
          { type: "button", className: "tab", text: "Büyük Klasörler", i18n: "cleanerTabLarge", dataset: { cleantab: "large" } },
        ],
      },
      {
        items: [
          { type: "button", id: "btn-cleaner-scan", className: "btn btn-primary btn-sm", text: "↻ Tara", i18n: "cleanerScanBtn", onClick: scanDiskCleaner },
        ],
      },
    ],
  });

  const statusbar = document.createElement("div");
  statusbar.className = "files-statusbar";
  statusbar.innerHTML = `<span id="cleaner-status-left">-</span><span id="cleaner-status-right"></span>`;

  const body = `
    <div class="monitor-body">
      <div id="cleaner-cmd-out" class="diag-pre" style="display:none;max-height:100px;"></div>
      <div id="cleaner-pane-targets" class="mon-pane" style="gap:6px;"></div>
      <div id="cleaner-pane-large" class="mon-pane" style="display:none;gap:6px;"></div>
    </div>
  `;

  createOsWindow({
    id: "win-cleaner",
    title: "Disk Temizleyici",
    titleI18n: "cleanerTitle",
    geometry: { top: 74, left: 230, width: 640, height: 470 },
    toolbar,
    body,
    statusbar,
    onOpen: () => scanDiskCleaner(),
  });

  document.querySelectorAll("[data-cleantab]").forEach((btn) => {
    btn.onclick = () => {
      currentCleanerTab = btn.dataset.cleantab;
      document.querySelectorAll("[data-cleantab]").forEach((b) => b.classList.toggle("active", b.dataset.cleantab === currentCleanerTab));
      document.getElementById("cleaner-pane-targets").style.display = currentCleanerTab === "targets" ? "flex" : "none";
      document.getElementById("cleaner-pane-large").style.display = currentCleanerTab === "large" ? "flex" : "none";
    };
  });
}

export async function scanDiskCleaner() {
  const targetsEl = document.getElementById("cleaner-pane-targets");
  const largeEl = document.getElementById("cleaner-pane-large");
  if (targetsEl) targetsEl.innerHTML = `<div class="empty">${t("loading")}</div>`;

  const { ok, data } = await apiJson("/api/cleaner/scan");
  if (!ok) return;
  scanData = {
    targets: data.targets || [],
    largeDirs: data.largeDirs || [],
  };

  let totalReclaimable = 0;
  targetsEl.innerHTML = "";
  if (scanData.targets.length === 0) {
    targetsEl.innerHTML = `<div class="empty">-</div>`;
  } else {
    for (const item of scanData.targets) {
      totalReclaimable += item.bytes || 0;
      const row = document.createElement("div");
      row.className = "acc-row";
      row.innerHTML = `
        <div>
          <div>${escapeHtml(item.name)}</div>
          <div class="acc-row-meta">${escapeHtml(item.path)}${item.count ? ` • ${item.count} ${t("itemsWord")}` : ""}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="perm-badge" style="color:${item.bytes > 0 ? "#d29922" : "var(--muted)"};">${item.bytes > 0 ? formatBytes(item.bytes) : "—"}</span>
          <button class="btn btn-sm btn-danger">${t("cleanerCleanBtn")}</button>
        </div>
      `;
      row.querySelector("button").onclick = () => runCleanerTarget(item);
      targetsEl.appendChild(row);
    }
  }

  largeEl.innerHTML = "";
  if (scanData.largeDirs.length === 0) {
    largeEl.innerHTML = `<div class="empty">-</div>`;
  } else {
    for (const d of scanData.largeDirs) {
      const row = document.createElement("div");
      row.className = "acc-row";
      row.innerHTML = `
        <div><code>${escapeHtml(d.path)}</code></div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="perm-badge">${formatBytes(d.bytes)}</span>
          <button class="btn btn-sm">${t("ctxOpen")}</button>
        </div>
      `;
      row.querySelector("button").onclick = () => createFileManagerWindow(d.path);
      largeEl.appendChild(row);
    }
  }

  document.getElementById("cleaner-status-left").textContent = `${scanData.targets.length} ${t("cleanerCategoriesWord")}`;
  document.getElementById("cleaner-status-right").textContent = `${t("cleanerReclaimable")}: ${formatBytes(totalReclaimable)}`;
}

async function runCleanerTarget(item) {
  if (!confirm(`${item.name} (${item.path}) — ${t("cleanerConfirm")}`)) return;
  const outEl = document.getElementById("cleaner-cmd-out");
  outEl.style.display = "block";
  outEl.textContent = `Cleaning ${item.name}...`;
  const { ok, data } = await apiJson("/api/cleaner/clean", { target: item.id });
  outEl.textContent = ok ? `✓ ${data.output || "Cleaned."}` : `✗ ${data.error || "Failed"}`;
  await scanDiskCleaner();
}
