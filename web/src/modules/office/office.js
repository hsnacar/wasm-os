// ============================================================
// Module: Office Suite (LibreOffice Docker App + Web Office)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml, isHostAllowed, userProfile, syncProfileToServer, runtime } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { openWindow } from "../../core/windowManager.js";
import { navigateInternalBrowser } from "../browser/browser.js";
import { t } from "../../core/i18n.js";

let lastOfficeStatus = null;

const ONLINE_TOOL_CATEGORIES = [
  {
    titleKey: "officeCatOffice",
    tools: [
      { icon: "📄", name: "Google Docs", descKey: "officeDescGDocs", url: "https://docs.google.com", pattern: "*.google.com" },
      { icon: "📊", name: "Google Sheets", descKey: "officeDescGSheets", url: "https://sheets.google.com", pattern: "*.google.com" },
      { icon: "📘", name: "Microsoft 365", descKey: "officeDescM365", url: "https://www.office.com", pattern: "*.office.com" },
      { icon: "🔐", name: "CryptPad", descKey: "officeDescCryptpad", url: "https://cryptpad.fr", pattern: "*.cryptpad.fr" },
      { icon: "📐", name: "Overleaf", descKey: "officeDescOverleaf", url: "https://www.overleaf.com", pattern: "*.overleaf.com" },
      { icon: "📝", name: "Notion", descKey: "officeDescNotion", url: "https://www.notion.so", pattern: "*.notion.so" },
    ],
  },
  {
    titleKey: "officeCatDesign",
    tools: [
      { icon: "🎨", name: "Figma", descKey: "officeDescFigma", url: "https://www.figma.com", pattern: "*.figma.com" },
      { icon: "🖌️", name: "Penpot", descKey: "officeDescPenpot", url: "https://design.penpot.app", pattern: "*.penpot.app" },
      { icon: "🖼️", name: "Photopea", descKey: "officeDescPhotopea", url: "https://www.photopea.com", pattern: "*.photopea.com" },
      { icon: "✏️", name: "Excalidraw", descKey: "officeDescExcalidraw", url: "https://excalidraw.com", pattern: "*.excalidraw.com" },
      { icon: "🔀", name: "Draw.io", descKey: "officeDescDrawio", url: "https://app.diagrams.net", pattern: "*.diagrams.net" },
      { icon: "✨", name: "Canva", descKey: "officeDescCanva", url: "https://www.canva.com", pattern: "*.canva.com" },
    ],
  },
  {
    titleKey: "officeCatDev",
    tools: [
      { icon: "💻", name: "VS Code Web", descKey: "officeDescVscode", url: "https://vscode.dev", pattern: "*.vscode.dev" },
      { icon: "🚀", name: "Hoppscotch", descKey: "officeDescHoppscotch", url: "https://hoppscotch.io", pattern: "*.hoppscotch.io" },
      { icon: "⚡", name: "StackBlitz", descKey: "officeDescStackblitz", url: "https://stackblitz.com", pattern: "*.stackblitz.com" },
      { icon: "🔎", name: "Regex101", descKey: "officeDescRegex101", url: "https://regex101.com", pattern: "*.regex101.com" },
      { icon: "🌳", name: "JSON Crack", descKey: "officeDescJsoncrack", url: "https://jsoncrack.com/editor", pattern: "*.jsoncrack.com" },
      { icon: "⏰", name: "Crontab Guru", descKey: "officeDescCrontab", url: "https://crontab.guru", pattern: "*.crontab.guru" },
    ],
  },
  {
    titleKey: "officeCatMedia",
    tools: [
      { icon: "🗜️", name: "Squoosh", descKey: "officeDescSquoosh", url: "https://squoosh.app", pattern: "*.squoosh.app" },
      { icon: "🧩", name: "SVGOMG", descKey: "officeDescSvgomg", url: "https://jakearchibald.github.io/svgomg/", pattern: "jakearchibald.github.io" },
    ],
  },
];

function renderOnlineToolsGrid() {
  const host = document.getElementById("office-online-tools-grid");
  if (!host) return;
  host.innerHTML = ONLINE_TOOL_CATEGORIES.map(
    (cat) => `
      <div style="margin-bottom:10px;">
        <div style="font-size:12px;font-weight:600;margin-bottom:6px;color:var(--muted);">${escapeHtml(t(cat.titleKey))}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(195px,1fr));gap:8px;">
          ${cat.tools
            .map(
              (tool) => `
                <button type="button" class="btn btn-sm office-web-btn" data-url="${escapeHtml(tool.url)}" data-pattern="${escapeHtml(tool.pattern)}" style="display:flex;flex-direction:column;align-items:flex-start;text-align:left;padding:8px 10px;height:auto;gap:3px;">
                  <strong style="font-size:12px;">${tool.icon} ${escapeHtml(tool.name)}</strong>
                  <span style="font-size:11px;color:var(--muted);white-space:normal;line-height:1.35;">${escapeHtml(t(tool.descKey))}</span>
                </button>`
            )
            .join("")}
        </div>
      </div>`
  ).join("");

  host.querySelectorAll(".office-web-btn").forEach((btn) => {
    btn.addEventListener("click", () => openInWebOffice(btn.dataset.url, btn.dataset.pattern));
  });
}

async function openInWebOffice(url, domainPattern) {
  try {
    const parsed = new URL(url);
    if (!isHostAllowed(parsed.hostname)) {
      userProfile.preferences.allowedHosts = userProfile.preferences.allowedHosts || [];
      const pat = domainPattern || parsed.hostname;
      if (!userProfile.preferences.allowedHosts.includes(pat)) {
        userProfile.preferences.allowedHosts.push(pat);
        await syncProfileToServer();
        showNotification(`${pat} ${t("officeHostAllowed")}`, "info");
      }
    }
  } catch {}
  openWindow("win-browser");
  navigateInternalBrowser(url);
}

export function initOfficeModule() {
  const toolbar = createToolbar({
    groups: [
      {
        items: [
          {
            type: "span",
            id: "office-status-badge",
            className: "perm-badge",
            text: "LibreOffice",
          },
          {
            type: "button",
            id: "btn-office-refresh",
            className: "btn btn-sm",
            text: t("refresh"),
            dataset: { i18n: "refresh" },
            onClick: () => loadOfficeStatus(true),
          },
          {
            type: "button",
            id: "btn-office-open-browser",
            className: "btn btn-sm",
            text: t("officeOpenBrowserBtn"),
            dataset: { i18n: "officeOpenBrowserBtn" },
            hidden: true,
            onClick: () => {
              const p = lastOfficeStatus?.port || 13000;
              openWindow("win-browser");
              navigateInternalBrowser(`localhost:${p}/`);
            },
          },
          {
            type: "button",
            id: "btn-office-stop",
            className: "btn btn-sm",
            text: t("officeStopBtn"),
            dataset: { i18n: "officeStopBtn" },
            hidden: true,
            onClick: () => runOfficeAction("stop"),
          },
          {
            type: "button",
            id: "btn-office-remove",
            className: "btn btn-sm btn-danger",
            text: t("officeRemoveBtn"),
            dataset: { i18n: "officeRemoveBtn" },
            hidden: true,
            onClick: () => {
              if (confirm(t("officeRemoveConfirm"))) runOfficeAction("remove");
            },
          },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;height:100%;overflow:hidden;">
      <div id="office-setup-pane" style="display:flex;flex-direction:column;gap:12px;padding:14px;overflow:auto;height:100%;">
        <div class="monitor-card">
          <h4 style="margin-top:0;" data-i18n="officeDockerTitle">${t("officeDockerTitle")}</h4>
          <p class="subtitle" style="margin:0 0 10px;" data-i18n="officeDockerDesc">${t("officeDockerDesc")}</p>
          <div id="office-docker-notice" class="subtitle-inline" style="display:none;margin-bottom:8px;color:#f0b429;"></div>
          <div id="office-docker-form" style="display:grid;grid-template-columns:130px 1fr;gap:8px;margin-bottom:10px;">
            <div>
              <label class="field-label" for="office-port-input">Port</label>
              <input id="office-port-input" class="modal-input" type="number" min="1024" max="65535" value="13000" />
            </div>
            <div>
              <label class="field-label" for="office-docsdir-input" data-i18n="officeDocsDirLabel">${t("officeDocsDirLabel")}</label>
              <input id="office-docsdir-input" class="modal-input" type="text" value="" placeholder="/" />
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button id="btn-office-start" class="btn btn-primary btn-sm" type="button" data-i18n="officeStartBtn">${t("officeStartBtn")}</button>
            <span class="subtitle-inline" style="font-size:11px;" data-i18n="officeVolumeHint">${t("officeVolumeHint")}</span>
          </div>
        </div>

        <div class="monitor-card">
          <h4 style="margin-top:0;" data-i18n="officeTabWeb">${t("officeTabWeb")}</h4>
          <div id="office-online-tools-grid"></div>
        </div>
      </div>

      <iframe id="office-libre-frame" style="display:none;width:100%;height:100%;border:0;background:#111;" sandbox="allow-scripts allow-forms allow-same-origin allow-downloads allow-popups" title="LibreOffice"></iframe>
    </div>
  `;

  createOsWindow({
    id: "win-office",
    title: "Ofis (LibreOffice)",
    titleI18n: "officeTitle",
    geometry: { top: 52, left: 160, width: 920, height: 600 },
    toolbar,
    body,
    onOpen: () => loadOfficeStatus(false),
  });

  document.getElementById("btn-office-start")?.addEventListener("click", () => runOfficeAction("start"));
  renderOnlineToolsGrid();

  runtime.onLanguageChange.push(() => {
    renderOnlineToolsGrid();
    if (document.getElementById("win-office")?.style.display !== "none") {
      loadOfficeStatus(false);
    }
  });
}

async function runOfficeAction(action) {
  const startBtn = document.getElementById("btn-office-start");
  const port = parseInt(document.getElementById("office-port-input")?.value || "13000", 10) || 13000;
  const docsDir = document.getElementById("office-docsdir-input")?.value.trim() || "";
  if (action === "start" && startBtn) {
    startBtn.disabled = true;
    startBtn.textContent = t("officeStartingBtn");
  }
  try {
    const res = await fetch(apiUrl("/api/office/action"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ action, port, docsDir }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      showNotification(out.error || t("officeActionErr"), "error");
      return;
    }
    showNotification(`LibreOffice: ${action}`, "success");
    await loadOfficeStatus(true);
  } finally {
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.textContent = t("officeStartBtn");
    }
  }
}

export async function loadOfficeStatus(reloadFrame = false) {
  const setupPane = document.getElementById("office-setup-pane");
  const frame = document.getElementById("office-libre-frame");
  const badge = document.getElementById("office-status-badge");
  const notice = document.getElementById("office-docker-notice");
  const form = document.getElementById("office-docker-form");
  const startBtn = document.getElementById("btn-office-start");
  const stopBtn = document.getElementById("btn-office-stop");
  const rmBtn = document.getElementById("btn-office-remove");
  const brBtn = document.getElementById("btn-office-open-browser");
  const dirInp = document.getElementById("office-docsdir-input");
  const portInp = document.getElementById("office-port-input");

  try {
    const res = await fetch(apiUrl("/api/office/status"), { headers: apiHeaders() });
    const data = await res.json();
    lastOfficeStatus = data;

    if (dirInp && !dirInp.value && data.docsDir) dirInp.value = data.docsDir;
    if (portInp && data.port) portInp.value = String(data.port);

    if (data.running) {
      if (badge) badge.textContent = `● LibreOffice :${data.port}`;
      if (setupPane) setupPane.style.display = "none";
      if (stopBtn) stopBtn.style.display = data.canManage ? "" : "none";
      if (rmBtn) rmBtn.style.display = data.canManage ? "" : "none";
      if (brBtn) brBtn.style.display = "";
      if (frame) {
        frame.style.display = "block";
        const targetSrc = apiUrl(`/proxy/${data.port}/`);
        if (reloadFrame || !frame.getAttribute("src")) {
          frame.setAttribute("src", targetSrc);
        }
      }
      return;
    }

    if (frame) {
      frame.style.display = "none";
      frame.removeAttribute("src");
    }
    if (setupPane) setupPane.style.display = "flex";
    if (stopBtn) stopBtn.style.display = "none";
    if (brBtn) brBtn.style.display = "none";
    if (rmBtn) rmBtn.style.display = data.exists && data.canManage ? "" : "none";
    if (badge) badge.textContent = data.exists ? `○ LibreOffice (${t("officeStopped")})` : "LibreOffice";

    if (!data.dockerInstalled) {
      if (notice) {
        notice.textContent = t("officeNoDocker");
        notice.style.display = "block";
      }
      if (form) form.style.display = "none";
      if (startBtn) startBtn.style.display = "none";
    } else if (!data.canManage) {
      if (notice) {
        notice.textContent = t("officeNoPerm");
        notice.style.display = "block";
      }
      if (form) form.style.display = "none";
      if (startBtn) startBtn.style.display = "none";
    } else {
      if (notice) notice.style.display = "none";
      if (form) form.style.display = "grid";
      if (startBtn) {
        startBtn.style.display = "";
        startBtn.textContent = data.exists ? t("officeResumeBtn") : t("officeStartBtn");
      }
    }
  } catch {
    if (badge) badge.textContent = "LibreOffice";
  }
}
