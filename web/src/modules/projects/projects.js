// ============================================================
// Module: Desktop Project Shortcuts & Quick-Access Window
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { t } from "../../core/i18n.js";
import { escapeHtml, getActiveAccountId, runtime } from "../../core/state.js";
import { openWindow, closeWindow } from "../../core/windowManager.js";
import { createFileManagerWindow } from "../files/files.js";
import { navigateInternalBrowser } from "../browser/browser.js";
import { openLogSourceInViewer } from "../logs/logs.js";
import { runTermCommand } from "../terminal/terminal.js";
import { showContextMenu } from "../desktop/desktop.js";

const PROJECTS_STORAGE_KEY = "wasmos_projects_v1";

const SVG_PROJECT = `<svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><path d="M12 11v6"/><path d="M9 14h6"/></svg>`;

function loadProjects() {
  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch {}
  return [];
}

let projectsList = loadProjects();
let activeProjectId = null;
let editingProjectId = null;

function saveProjects() {
  localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projectsList));
}

export function initProjectsModule() {
  const toolbar = createToolbar({
    groups: [
      {
        items: [
          { type: "button", id: "btn-proj-edit", className: "btn btn-sm", text: "✏️ Düzenle", i18n: "editBtn", onClick: () => {
            const proj = projectsList.find((p) => p.id === activeProjectId);
            if (proj) openProjectModal(proj);
          }},
          { type: "button", id: "btn-proj-delete", className: "btn btn-sm btn-danger", text: "🗑 Sil", i18n: "deleteBtn", onClick: () => {
            if (!activeProjectId) return;
            projectsList = projectsList.filter((p) => p.id !== activeProjectId);
            saveProjects();
            activeProjectId = null;
            closeWindow("win-project");
            renderDesktopProjects();
          }},
        ],
      },
    ],
  });

  const body = `
    <div class="monitor-body">
      <div class="monitor-card">
        <div id="proj-win-note" class="subtitle" style="margin-bottom:8px;"></div>
        <div id="proj-win-meta" class="mon-kv">-</div>
      </div>
      <div class="monitor-card">
        <h4 data-i18n="projQuickActions">Hızlı Erişim</h4>
        <div class="proj-actions-grid">
          <button id="btn-proj-open-folder" class="btn btn-primary btn-sm" data-i18n="projOpenFolder">📁 Klasöre Git</button>
          <button id="btn-proj-open-term" class="btn btn-sm" data-i18n="projOpenTerm">>_ Terminalde Aç</button>
          <button id="btn-proj-open-browser" class="btn btn-sm" data-i18n="projOpenBrowser">🌐 Tarayıcıda Aç</button>
          <button id="btn-proj-open-log" class="btn btn-sm" data-i18n="projOpenLog">📜 Logu İzle</button>
        </div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-project",
    title: "Proje",
    titleI18n: "projectTitle",
    titleId: "proj-win-title",
    geometry: { top: 96, left: 260, width: 460, height: 340 },
    toolbar,
    body,
  });

  document.getElementById("icon-add-project").onclick = () => openProjectModal(null);
  document.getElementById("proj-modal-cancel").onclick = () => {
    document.getElementById("project-modal").style.display = "none";
  };
  document.getElementById("proj-modal-save").onclick = submitProjectModal;
  document.getElementById("proj-name-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitProjectModal();
  });

  document.getElementById("btn-proj-open-folder").onclick = () => {
    const proj = projectsList.find((p) => p.id === activeProjectId);
    if (proj?.path) createFileManagerWindow(proj.path);
  };
  document.getElementById("btn-proj-open-term").onclick = () => {
    const proj = projectsList.find((p) => p.id === activeProjectId);
    if (!proj?.path) return;
    openWindow("win-terminal");
    runTermCommand(`cd "${proj.path.replace(/"/g, '\\"')}"`);
  };
  document.getElementById("btn-proj-open-browser").onclick = () => {
    const proj = projectsList.find((p) => p.id === activeProjectId);
    if (!proj?.url) return;
    openProjectUrl(proj);
  };
  document.getElementById("btn-proj-open-log").onclick = () => {
    const proj = projectsList.find((p) => p.id === activeProjectId);
    if (proj?.logPath) openLogSourceInViewer(proj.logPath);
  };

  runtime.onLanguageChange.push(renderDesktopProjects);
  renderDesktopProjects();
}

function openProjectUrl(proj) {
  const url = (proj?.url || "").trim();
  if (!url) return;

  const isLocal = /^(?:https?:\/\/)?(?:(?:localhost|127\.0\.0\.1):)?\d{1,5}(?:\/[^\s]*)?$/i.test(url);
  if (isLocal) {
    openWindow("win-browser");
    navigateInternalBrowser(url);
    return;
  }

  // File path (absolute like /workspace/hasan/index.html or relative like index.html)
  if (url.startsWith("/") || !/^https?:\/\//i.test(url)) {
    const base = (proj.path || "/").replace(/\/+$/, "");
    const filePath = url.startsWith("/") ? url : `${base}/${url}`;
    openWindow("win-browser");
    document.getElementById("br-security-alert").style.display = "none";
    document.getElementById("br-url").value = filePath;
    document.getElementById("br-frame").src = `/api/file?path=${encodeURIComponent(filePath)}`;
    return;
  }

  // External http(s) URLs go through internal browser security guard (never open external tab)
  openWindow("win-browser");
  navigateInternalBrowser(url);
}

export function renderDesktopProjects() {
  const container = document.getElementById("desktop-projects-list");
  if (!container) return;
  const accId = getActiveAccountId();
  const scoped = projectsList.filter((p) => (p.accountId || "acc-local") === accId);

  container.innerHTML = "";
  for (const proj of scoped) {
    const btn = document.createElement("button");
    btn.className = "desktop-icon";
    btn.innerHTML = `
      <span class="icon-flat icon-purple">${SVG_PROJECT}</span>
      <span class="icon-label">${escapeHtml(proj.name)}</span>
    `;
    btn.onclick = (e) => {
      e.stopPropagation();
      document.querySelectorAll(".desktop-icon").forEach((d) => d.classList.remove("selected"));
      btn.classList.add("selected");
    };
    btn.ondblclick = () => openProjectWindow(proj);
    btn.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: `📂 ${t("ctxOpen")}`, action: () => openProjectWindow(proj) },
        { label: `📁 ${t("projOpenFolder")}`, action: () => createFileManagerWindow(proj.path) },
        {
          label: `>_ ${t("projOpenTerm")}`,
          action: () => {
            openWindow("win-terminal");
            runTermCommand(`cd "${proj.path.replace(/"/g, '\\"')}"`);
          },
        },
        ...(proj.url ? [{ label: `🌐 ${t("projOpenBrowser")}`, action: () => openProjectUrl(proj) }] : []),
        { sep: true },
        { label: `✏️ ${t("editBtn")}`, action: () => openProjectModal(proj) },
        {
          label: `🗑 ${t("deleteBtn")}`,
          danger: true,
          action: () => {
            projectsList = projectsList.filter((p) => p.id !== proj.id);
            saveProjects();
            if (activeProjectId === proj.id) closeWindow("win-project");
            renderDesktopProjects();
          },
        },
      ]);
    };
    container.appendChild(btn);
  }
}

export function openProjectWindow(proj) {
  activeProjectId = proj.id;
  document.getElementById("proj-win-title").textContent = proj.name;
  const noteEl = document.getElementById("proj-win-note");
  noteEl.textContent = proj.note || "";
  noteEl.style.display = proj.note ? "block" : "none";

  let meta = `${t("projPathLabel")}: <code>${escapeHtml(proj.path)}</code>`;
  if (proj.url) meta += `<br>${t("projUrlLabel")}: <code>${escapeHtml(proj.url)}</code>`;
  if (proj.logPath) meta += `<br>${t("projLogLabel")}: <code>${escapeHtml(proj.logPath)}</code>`;
  document.getElementById("proj-win-meta").innerHTML = meta;

  document.getElementById("btn-proj-open-browser").style.display = proj.url ? "inline-flex" : "none";
  document.getElementById("btn-proj-open-log").style.display = proj.logPath ? "inline-flex" : "none";

  openWindow("win-project");
}

export function openProjectModal(existingProj) {
  editingProjectId = existingProj ? existingProj.id : null;
  document.getElementById("proj-modal-title").textContent = existingProj ? t("editProjectTitle") : t("addProjectTitle");
  document.getElementById("proj-name-input").value = existingProj?.name || "";
  document.getElementById("proj-path-input").value = existingProj?.path || "/";
  document.getElementById("proj-url-input").value = existingProj?.url || "";
  document.getElementById("proj-log-input").value = existingProj?.logPath || "";
  document.getElementById("proj-note-input").value = existingProj?.note || "";
  document.getElementById("proj-modal-error").textContent = "";
  document.getElementById("project-modal").style.display = "flex";
  setTimeout(() => document.getElementById("proj-name-input").focus(), 20);
}

function submitProjectModal() {
  const name = document.getElementById("proj-name-input").value.trim();
  const path = document.getElementById("proj-path-input").value.trim() || "/";
  const url = document.getElementById("proj-url-input").value.trim();
  const logPath = document.getElementById("proj-log-input").value.trim();
  const note = document.getElementById("proj-note-input").value.trim();
  const errEl = document.getElementById("proj-modal-error");

  if (!name) {
    errEl.textContent = t("enterNameErr");
    return;
  }

  if (editingProjectId) {
    const idx = projectsList.findIndex((p) => p.id === editingProjectId);
    if (idx !== -1) {
      projectsList[idx] = { ...projectsList[idx], name, path, url, logPath, note };
      if (activeProjectId === editingProjectId) openProjectWindow(projectsList[idx]);
    }
  } else {
    projectsList.push({
      id: `proj-${Date.now()}`,
      accountId: getActiveAccountId(),
      name,
      path,
      url,
      logPath,
      note,
    });
  }

  saveProjects();
  document.getElementById("project-modal").style.display = "none";
  renderDesktopProjects();
}
