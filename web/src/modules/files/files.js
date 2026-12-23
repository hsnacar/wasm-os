// ============================================================
// Module: Multi-Window File Manager (List / Grid / NC Mode)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { runtime, escapeHtml, formatBytes } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { openWindow, syncActiveAppLabel } from "../../core/windowManager.js";
import { openFileByType } from "../media/media.js";
import {
  openCreateModal,
  deleteEntry,
  openItemContextMenu,
  showContextMenu,
  confirmOverwrite,
} from "../desktop/desktop.js";

const SVG_FOLDER = `<svg class="fs-svg dir" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`;
const SVG_FILE = `<svg class="fs-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
const SVG_SEARCH = `<svg class="fs-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;

let fileMgrCounter = 0;

export function createFileManagerWindow(initialPath = "/") {
  fileMgrCounter += 1;
  const num = fileMgrCounter;
  const winId = `win-files-${num}`;
  const offset = ((num - 1) % 4) * 28;

  const toolbar = createToolbar({
    groups: [
      {
        items: [
          { type: "button", className: "btn btn-sm fm-up", text: "⬆", title: "Up" },
          { type: "button", className: "btn btn-sm fm-refresh", text: "↻", title: t("refresh") },
          { type: "input", className: "fm-filter", placeholder: t("filterPlaceholder") },
          { type: "button", className: "btn btn-sm fm-find-btn", title: t("findBtnTitle") },
          { type: "button", className: "btn btn-sm fm-view-btn", text: "⊞", title: "List / Grid" },
        ],
      },
      {
        items: [
          { type: "button", className: "btn btn-sm fm-mkdir", text: t("newFolder") },
          { type: "button", className: "btn btn-sm fm-touch", text: t("newFile") },
          { type: "button", className: "btn btn-sm fm-upload", text: t("uploadBtn") },
          { type: "button", className: "btn btn-sm fm-nc-btn", text: t("ncModeBtn"), title: "Norton Commander" },
          { type: "button", className: "btn btn-sm fm-new-win", text: t("newWindowShort") },
        ],
      },
    ],
  });

  toolbar.querySelector(".fm-find-btn").innerHTML = SVG_SEARCH;

  const body = `
    <div class="files-body">
      <aside class="files-sidebar">
        <div class="sidebar-title">${t("locations")}</div>
        <button class="side-item" data-nav="/">${SVG_FOLDER} ./</button>
        ${
          runtime.currentRootPath === "/"
            ? `
        <button class="side-item" data-nav="/home">${SVG_FOLDER} /home</button>
        <button class="side-item" data-nav="/var">${SVG_FOLDER} /var</button>
        <button class="side-item" data-nav="/etc">${SVG_FOLDER} /etc</button>
        `
            : ""
        }
        ${
          (runtime.allowedDirs || []).length > 0
            ? `<div class="sidebar-title" style="margin-top:10px;">Grup Klasörleri</div>` +
              runtime.allowedDirs
                .map((d) => `<button class="side-item" data-nav="${escapeHtml(d)}" title="${escapeHtml(d)}">👥 ${escapeHtml(d.split("/").filter(Boolean).pop() || d)}</button>`)
                .join("")
            : ""
        }
      </aside>
      <div class="nc-local-pane" style="display:none;">
        <div class="nc-pane-header">
          <span class="nc-local-title nc-pane-path">${t("ncLocalTitle")}</span>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button class="btn btn-sm nc-local-refresh" title="↻">↻</button>
            <button class="btn btn-sm nc-pick-files-btn">${t("ncPickFilesBtn")}</button>
          </div>
        </div>
        <div class="nc-local-list">
          <div class="empty">${t("ncPickHint")}</div>
        </div>
      </div>
      <div class="nc-center-bar" style="display:none;">
        <button class="nc-transfer-btn nc-to-vps" title="Local → VPS (F5)">→</button>
        <button class="nc-transfer-btn nc-to-local" title="VPS → Local">←</button>
      </div>
      <div class="nc-right-pane">
        <div class="nc-pane-header nc-remote-header" style="display:none;">
          <span class="nc-remote-title nc-pane-path">🐧 VPS: ${initialPath}</span>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button class="btn btn-sm nc-remote-up" title="⬆ ..">⬆ ..</button>
            <button class="btn btn-sm nc-remote-refresh" title="↻">↻</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="file-table">
            <thead>
              <tr>
                <th class="th-name sortable" data-sort="name">${t("colName")} ↕</th>
                <th class="th-size sortable" data-sort="size">${t("colSize")} ↕</th>
                <th class="th-perms sortable" data-sort="mode">${t("colPerms")} ↕</th>
                <th class="th-owner sortable" data-sort="owner">${t("colOwner")} ↕</th>
              </tr>
            </thead>
            <tbody class="fm-tbody">
              <tr><td colspan="4" class="empty">${t("loading")}</td></tr>
            </tbody>
          </table>
          <div class="file-grid" style="display:none;"></div>
        </div>
      </div>
    </div>
    <div class="nc-fn-bar" style="display:none;">
      <button class="nc-fn-btn nc-f5"><strong>F5</strong><span>${t("ncF5Copy")}</span></button>
      <button class="nc-fn-btn nc-f6"><strong>←</strong><span>${t("ncF6Pull")}</span></button>
      <button class="nc-fn-btn nc-f7"><strong>F7</strong><span>${t("ncF7Mkdir")}</span></button>
      <button class="nc-fn-btn nc-f8"><strong>F8</strong><span>${t("ncF8Del")}</span></button>
    </div>
    <input class="fm-file-input" type="file" multiple style="display:none;" />
  `;

  const statusbar = document.createElement("div");
  statusbar.className = "files-statusbar";
  statusbar.innerHTML = `
    <span class="fm-status-left">-</span>
    <div class="fm-upload-progress">
      <div class="fm-upload-track"><div class="fm-upload-fill"></div></div>
      <span class="fm-upload-pct">0%</span>
    </div>
    <span class="fm-status-right"></span>
  `;

  const section = createOsWindow({
    id: winId,
    titleHtml: `<span class="fm-title-text">${t("filesTitle")} #${num}</span> — <code class="fm-path">${initialPath}</code>`,
    geometry: { top: 36 + offset, left: 114 + offset, width: 620, height: 460 },
    toolbar,
    body,
    statusbar,
  });

  const state = {
    id: winId,
    num,
    path: initialPath,
    entries: [],
    filter: "",
    viewMode: "list",
    sortBy: "name",
    sortAsc: true,
    isSearchResults: false,
    selectedName: "",
    selectedRemoteItem: null,
    ncMode: false,
    localFiles: [],
    localBridgeActive: false,
    selectedLocalIdx: -1,
    async loadLocalDownloads() {
      try {
        const res = await fetch("http://127.0.0.1:9091/list");
        if (!res.ok) throw new Error("bridge error");
        const data = await res.json();
        state.localBridgeActive = true;
        state.localFiles = (data.entries || [])
          .filter((e) => !e.isDir)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((e) => ({ name: e.name, size: e.size, fromBridge: true }));
        state.selectedLocalIdx = state.localFiles.length ? 0 : -1;
        section.querySelector(".nc-local-title").textContent = `💻 ${data.dir || "~/Downloads"}`;
        state.renderLocalPane();
      } catch {
        state.localBridgeActive = false;
        state.renderLocalPane();
      }
    },
    async uploadFiles(fileList) {
      if (!fileList || fileList.length === 0) return;
      const existingNames = new Set(state.entries.map((e) => e.name));
      const conflicts = Array.from(fileList)
        .filter((f) => existingNames.has(f.name))
        .map((f) => f.name);
      if (conflicts.length > 0) {
        const ok = await confirmOverwrite(conflicts.join(", "));
        if (!ok) return;
      }
      const progWrap = section.querySelector(".fm-upload-progress");
      const progFill = section.querySelector(".fm-upload-fill");
      const progPct = section.querySelector(".fm-upload-pct");
      const statusRight = section.querySelector(".fm-status-right");

      progWrap.style.display = "flex";
      progFill.style.width = "0%";
      progPct.textContent = "0%";
      statusRight.textContent = "Preparing...";

      const fd = new FormData();
      fd.append("dir", state.path);
      for (const f of fileList) {
        if (f.fromBridge) {
          const r = await fetch(`http://127.0.0.1:9091/file?name=${encodeURIComponent(f.name)}`);
          if (!r.ok) continue;
          const blob = await r.blob();
          fd.append("file", blob, f.name);
        } else {
          fd.append("file", f, f.name);
        }
      }

      const result = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", apiUrl("/api/upload"));
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.round((ev.loaded / ev.total) * 100);
            progFill.style.width = `${pct}%`;
            progPct.textContent = `${pct}%`;
            statusRight.textContent =
              pct >= 100
                ? `${formatBytes(ev.total)} • ...`
                : `${formatBytes(ev.loaded)} / ${formatBytes(ev.total)}`;
          }
        };
        xhr.onload = () => {
          try {
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, data: JSON.parse(xhr.responseText), status: xhr.statusText });
          } catch {
            resolve({ ok: false, data: { error: xhr.statusText }, status: xhr.statusText });
          }
        };
        xhr.onerror = () => resolve({ ok: false, data: { error: "Network error" } });
        xhr.send(fd);
      });

      progWrap.style.display = "none";
      if (result.ok) {
        statusRight.textContent = `✓ ${result.data.uploaded} ${t("uploadedMsg")}`;
        await state.load(state.path);
      } else {
        const msg = result.data?.error || "Upload failed";
        statusRight.textContent = `✗ ${msg}`;
        showNotification(`Upload error: ${msg}`, "error");
      }
    },
    async downloadToLocal(item) {
      if (!item || item.isDir) return;
      if (state.localBridgeActive) {
        const exists = state.localFiles.some((f) => f.name === item.name);
        if (exists) {
          const ok = await confirmOverwrite(item.name);
          if (!ok) return;
        }
        const res = await fetch(apiUrl(`/api/file?path=${encodeURIComponent(item.path)}`), { headers: apiHeaders() });
        if (!res.ok) return;
        const blob = await res.blob();
        const saveRes = await fetch(`http://127.0.0.1:9091/save?name=${encodeURIComponent(item.name)}`, {
          method: "POST",
          body: blob,
        });
        if (saveRes.ok) {
          await state.loadLocalDownloads();
          section.querySelector(".fm-status-right").textContent = `✓ 1 ${t("downloadedMsg")}`;
          return;
        }
      }
      const a = document.createElement("a");
      a.href = apiUrl(`/api/file?path=${encodeURIComponent(item.path)}`);
      a.download = item.name;
      a.click();
      section.querySelector(".fm-status-right").textContent = `✓ 1 ${t("downloadedMsg")}`;
    },
    renderLocalPane() {
      const list = section.querySelector(".nc-local-list");
      list.innerHTML = "";
      if (state.localFiles.length === 0) {
        list.innerHTML = `<div class="empty">${t("ncPickHint")}</div>`;
        return;
      }
      state.localFiles.forEach((f, idx) => {
        const row = document.createElement("div");
        row.className = `nc-local-item ${idx === state.selectedLocalIdx ? "selected-row" : ""}`;
        row.innerHTML = `<span class="nc-local-name" title="${escapeHtml(f.name)}">📄 ${escapeHtml(f.name)}</span><span class="nc-local-size">${formatBytes(f.size)}</span>`;
        row.onclick = () => {
          state.selectedLocalIdx = idx;
          state.renderLocalPane();
        };
        row.ondblclick = () => state.uploadFiles([f]);
        list.appendChild(row);
      });
    },
    renderEntries() {
      const table = section.querySelector(".file-table");
      const tbody = section.querySelector(".fm-tbody");
      const grid = section.querySelector(".file-grid");
      const statusLeft = section.querySelector(".fm-status-left");
      const statusRight = section.querySelector(".fm-status-right");

      const q = state.filter.toLowerCase();
      const filtered = state.isSearchResults
        ? state.entries
        : state.entries.filter((e) => !q || e.name.toLowerCase().includes(q));
      filtered.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        let cmp = 0;
        if (state.sortBy === "size") cmp = a.size - b.size;
        else if (state.sortBy === "mode") cmp = a.modeInt - b.modeInt;
        else if (state.sortBy === "owner") cmp = (a.owner || "").localeCompare(b.owner || "");
        else cmp = a.name.localeCompare(b.name);
        return state.sortAsc ? cmp : -cmp;
      });

      const totalBytes = filtered.reduce((acc, item) => acc + (item.isDir ? 0 : item.size), 0);
      statusLeft.textContent = `${filtered.length} ${t("itemsWord")} • ${t("totalWord")}: ${formatBytes(totalBytes)}`;
      statusRight.textContent = state.selectedName ? `${t("selectedWord")}: ${state.selectedName}` : "";

      if (state.viewMode === "grid") {
        table.style.display = "none";
        grid.style.display = "grid";
        grid.innerHTML = "";
        if (filtered.length === 0) {
          grid.innerHTML = `<div class="empty" style="grid-column:1/-1">${t("emptyFolder")}</div>`;
          return;
        }
        for (const item of filtered) {
          const card = document.createElement("div");
          card.className = "file-card";
          card.innerHTML = `
            <div class="file-card-icon">${item.isDir ? SVG_FOLDER : SVG_FILE}</div>
            <div class="file-card-name">${escapeHtml(item.name)}</div>
            <div class="file-card-meta">${item.isDir ? item.modeOctal.slice(-3) : formatBytes(item.size)}</div>
          `;
          card.onclick = () => {
            grid.querySelectorAll(".file-card").forEach((c) => c.classList.remove("selected-row"));
            card.classList.add("selected-row");
            state.selectedName = item.name;
            statusRight.textContent = `${t("selectedWord")}: ${item.name}`;
          };
          card.ondblclick = () => {
            if (item.isDir) state.load(item.path);
            else openFileByType(item.path);
          };
          card.oncontextmenu = (e) => {
            e.preventDefault();
            e.stopPropagation();
            card.click();
            openItemContextMenu(e.clientX, e.clientY, winId, state, item);
          };
          grid.appendChild(card);
        }
        return;
      }

      grid.style.display = "none";
      table.style.display = "table";
      if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" class="empty">${t("emptyFolder")}</td></tr>`;
        return;
      }

      tbody.innerHTML = "";
      for (const item of filtered) {
        const tr = document.createElement("tr");

        const tdName = document.createElement("td");
        const span = document.createElement("span");
        span.className = `file-name ${item.isDir ? "dir" : ""}`;
        const lockBadge = item.writable === false ? `<span title="Salt Okunur / Yazma Yetkisi Yok" style="opacity:0.7;font-size:11px;margin-left:4px;">🔒</span>` : "";
        span.innerHTML = `${item.isDir ? SVG_FOLDER : SVG_FILE}<span>${escapeHtml(item.name)}</span>${lockBadge}`;
        tdName.appendChild(span);

        tr.onclick = () => {
          tbody.querySelectorAll("tr").forEach((r) => r.classList.remove("selected-row"));
          tr.classList.add("selected-row");
          state.selectedName = item.name;
          state.selectedRemoteItem = item;
          statusRight.textContent = `${t("selectedWord")}: ${item.name}`;
        };
        tr.ondblclick = () => {
          if (item.isDir) state.load(item.path);
          else openFileByType(item.path);
        };
        tr.oncontextmenu = (e) => {
          e.preventDefault();
          e.stopPropagation();
          tr.click();
          openItemContextMenu(e.clientX, e.clientY, winId, state, item);
        };

        const tdSize = document.createElement("td");
        tdSize.textContent = item.isDir ? "-" : formatBytes(item.size);

        const tdPerm = document.createElement("td");
        tdPerm.innerHTML = `<span class="perm-badge">${item.modeOctal.slice(-3)}</span>`;

        const tdOwner = document.createElement("td");
        const ownerLabel = item.group && item.group !== "-" ? `${item.owner || "-"}:${item.group}` : (item.owner || "-");
        tdOwner.innerHTML = `<span class="perm-badge">${escapeHtml(ownerLabel)}</span>`;

        tr.append(tdName, tdSize, tdPerm, tdOwner);
        tbody.appendChild(tr);
      }
    },
    async findRecursive(query) {
      const q = (query || "").trim();
      if (!q) {
        state.isSearchResults = false;
        return state.load(state.path);
      }
      const tbody = section.querySelector(".fm-tbody");
      tbody.innerHTML = `<tr><td colspan="4" class="empty">${t("loading")}</td></tr>`;
      const res = await fetch(apiUrl(`/api/find?path=${encodeURIComponent(state.path)}&q=${encodeURIComponent(q)}`), { headers: apiHeaders() });
      const data = await res.json();
      if (!res.ok) {
        tbody.innerHTML = `<tr><td colspan="4" class="empty">${data.error}</td></tr>`;
        return;
      }
      state.isSearchResults = true;
      state.entries = data.entries || [];
      state.renderEntries();
      section.querySelector(".fm-status-right").textContent = `🔍 ${state.entries.length}${data.truncated ? "+" : ""}`;
    },
    async load(path) {
      state.path = path || "/";
      state.isSearchResults = false;
      state.filter = "";
      section.querySelector(".fm-filter").value = "";
      state.selectedName = "";
      section.querySelector(".fm-path").textContent = state.path;
      syncActiveAppLabel(winId);
      section.querySelector(".nc-remote-title").textContent = `🐧 ${runtime.currentUser}@${runtime.currentHostname}: ${state.path}`;
      const tbody = section.querySelector(".fm-tbody");
      tbody.innerHTML = `<tr><td colspan="4" class="empty">${t("loading")}</td></tr>`;

      const res = await fetch(apiUrl(`/api/list?path=${encodeURIComponent(state.path)}`), { headers: apiHeaders() });
      const data = await res.json();
      if (!res.ok) {
        if (state.path !== "/") {
          return state.load("/");
        }
        tbody.innerHTML = `<tr><td colspan="4" class="empty">${data.error}</td></tr>`;
        return;
      }
      state.entries = data.entries || [];
      state.renderEntries();
    },
    renderSidebar() {
      const aside = section.querySelector(".files-sidebar");
      if (!aside) return;
      const dirs = runtime.allowedDirs || [];
      aside.innerHTML = `
        <div class="sidebar-title">${t("locations")}</div>
        <button class="side-item" data-nav="/">${SVG_FOLDER} ./</button>
        ${
          runtime.currentRootPath === "/"
            ? `
        <button class="side-item" data-nav="/home">${SVG_FOLDER} /home</button>
        <button class="side-item" data-nav="/var">${SVG_FOLDER} /var</button>
        <button class="side-item" data-nav="/etc">${SVG_FOLDER} /etc</button>
        `
            : ""
        }
        ${
          dirs.length > 0
            ? `<div class="sidebar-title" style="margin-top:10px;">${t("groupFoldersTitle")}</div>` +
              dirs
                .map((d) => `<button class="side-item" data-nav="${escapeHtml(d)}" title="${escapeHtml(d)}">👥 ${escapeHtml(d.split("/").filter(Boolean).pop() || d)}</button>`)
                .join("")
            : ""
        }
      `;
      aside.onclick = (e) => {
        const btn = e.target.closest(".side-item");
        if (btn?.dataset.nav) state.load(btn.dataset.nav);
      };
    },
    refresh() {
      section.querySelector(".fm-title-text").textContent = `${t("filesTitle")} #${state.num}`;
      section.querySelector(".fm-refresh").title = t("refresh");
      section.querySelector(".fm-filter").placeholder = t("filterPlaceholder");
      section.querySelector(".fm-mkdir").textContent = t("newFolder");
      section.querySelector(".fm-touch").textContent = t("newFile");
      section.querySelector(".fm-new-win").textContent = t("newWindowShort");
      state.renderSidebar();
      section.querySelector(".th-name").textContent = `${t("colName")} ↕`;
      section.querySelector(".th-size").textContent = `${t("colSize")} ↕`;
      section.querySelector(".th-perms").textContent = `${t("colPerms")} ↕`;
      section.querySelector(".th-owner").textContent = `${t("colOwner")} ↕`;
      state.load(state.path);
    },
  };

  runtime.fileManagers.set(winId, state);

  section.querySelector(".fm-up").onclick = () => {
    if (state.path === "/") return;
    const parts = state.path.split("/").filter(Boolean);
    parts.pop();
    state.load("/" + parts.join("/"));
  };
  section.querySelector(".fm-refresh").onclick = () => state.load(state.path);
  section.querySelector(".fm-filter").oninput = (e) => {
    state.filter = e.target.value;
    if (!state.filter && state.isSearchResults) {
      state.load(state.path);
    } else if (!state.isSearchResults) {
      state.renderEntries();
    }
  };
  section.querySelector(".fm-filter").addEventListener("keydown", (e) => {
    if (e.key === "Enter") state.findRecursive(e.target.value);
  });
  section.querySelector(".fm-find-btn").onclick = () => {
    state.findRecursive(section.querySelector(".fm-filter").value);
  };
  section.querySelector(".fm-view-btn").onclick = (e) => {
    state.viewMode = state.viewMode === "list" ? "grid" : "list";
    e.target.textContent = state.viewMode === "list" ? "⊞" : "☰";
    state.renderEntries();
  };
  section.querySelectorAll(".sortable").forEach((th) => {
    th.onclick = () => {
      const key = th.dataset.sort;
      if (state.sortBy === key) state.sortAsc = !state.sortAsc;
      else { state.sortBy = key; state.sortAsc = true; }
      state.renderEntries();
    };
  });
  section.querySelector(".fm-mkdir").onclick = () => {
    runtime.activeFileMgrId = winId;
    openCreateModal("folder");
  };
  section.querySelector(".fm-touch").onclick = () => {
    runtime.activeFileMgrId = winId;
    openCreateModal("file");
  };
  section.querySelector(".fm-upload").onclick = () => {
    runtime.activeFileMgrId = winId;
    section.querySelector(".fm-file-input").click();
  };
  section.querySelector(".fm-file-input").onchange = (e) => {
    const files = Array.from(e.target.files || []);
    if (state.ncMode && files.length) {
      state.localFiles = files;
      state.selectedLocalIdx = 0;
      state.renderLocalPane();
    } else if (files.length) {
      state.uploadFiles(files);
    }
    e.target.value = "";
  };
  section.querySelector(".fm-nc-btn").onclick = () => {
    state.ncMode = !state.ncMode;
    section.querySelector(".files-sidebar").style.display = state.ncMode ? "none" : "flex";
    section.querySelector(".nc-local-pane").style.display = state.ncMode ? "flex" : "none";
    section.querySelector(".nc-center-bar").style.display = state.ncMode ? "flex" : "none";
    section.querySelector(".nc-remote-header").style.display = state.ncMode ? "flex" : "none";
    section.querySelector(".nc-fn-bar").style.display = state.ncMode ? "flex" : "none";
    if (state.ncMode && section.offsetWidth < 780) section.style.width = "820px";
    if (state.ncMode) state.loadLocalDownloads();
  };
  section.querySelector(".nc-local-refresh").onclick = () => state.loadLocalDownloads();
  section.querySelector(".nc-remote-refresh").onclick = () => state.load(state.path);
  section.querySelector(".nc-remote-up").onclick = () => section.querySelector(".fm-up").click();
  section.querySelector(".nc-pick-files-btn").onclick = () => section.querySelector(".fm-file-input").click();

  const localPane = section.querySelector(".nc-local-pane");
  localPane.addEventListener("dragover", (e) => { e.preventDefault(); localPane.classList.add("drag-over"); });
  localPane.addEventListener("dragleave", () => localPane.classList.remove("drag-over"));
  localPane.addEventListener("drop", (e) => {
    e.preventDefault();
    localPane.classList.remove("drag-over");
    if (e.dataTransfer?.files?.length) {
      state.localFiles = Array.from(e.dataTransfer.files);
      state.selectedLocalIdx = 0;
      state.renderLocalPane();
    }
  });

  const pushSelectedToVps = () => {
    const f = state.localFiles[state.selectedLocalIdx];
    if (f && !f.downloadedOnly) state.uploadFiles([f]);
  };
  const pullSelectedToLocal = () => {
    if (state.selectedRemoteItem && !state.selectedRemoteItem.isDir) {
      state.downloadToLocal(state.selectedRemoteItem);
    }
  };
  section.querySelector(".nc-to-vps").onclick = pushSelectedToVps;
  section.querySelector(".nc-to-local").onclick = pullSelectedToLocal;
  section.querySelector(".nc-f5").onclick = pushSelectedToVps;
  section.querySelector(".nc-f6").onclick = pullSelectedToLocal;
  section.querySelector(".nc-f7").onclick = () => {
    runtime.activeFileMgrId = winId;
    openCreateModal("folder");
  };
  section.querySelector(".nc-f8").onclick = () => {
    if (state.selectedRemoteItem) {
      runtime.activeFileMgrId = winId;
      deleteEntry(state.selectedRemoteItem.path, state.selectedRemoteItem.name);
    }
  };

  section.tabIndex = 0;
  section.addEventListener("keydown", (e) => {
    if (!state.ncMode) return;
    if (e.key === "F5") {
      e.preventDefault();
      const f = state.localFiles[state.selectedLocalIdx];
      if (f) state.uploadFiles([f]);
    } else if (e.key === "F7") {
      e.preventDefault();
      runtime.activeFileMgrId = winId;
      openCreateModal("folder");
    } else if (e.key === "F8" && state.selectedRemoteItem) {
      e.preventDefault();
      runtime.activeFileMgrId = winId;
      deleteEntry(state.selectedRemoteItem.path, state.selectedRemoteItem.name);
    } else if (e.key === "Delete" && state.selectedName && !["INPUT", "TEXTAREA", "SELECT"].includes(e.target?.tagName)) {
      e.preventDefault();
      runtime.activeFileMgrId = winId;
      const targetPath = state.path === "/" ? `/${state.selectedName}` : `${state.path}/${state.selectedName}`;
      deleteEntry(targetPath, state.selectedName);
    }
  });

  const tableWrap = section.querySelector(".table-wrap");
  tableWrap.addEventListener("dragover", (e) => { e.preventDefault(); tableWrap.classList.add("drag-over"); });
  tableWrap.addEventListener("dragleave", () => tableWrap.classList.remove("drag-over"));
  tableWrap.addEventListener("drop", (e) => {
    e.preventDefault();
    tableWrap.classList.remove("drag-over");
    if (e.dataTransfer?.files?.length) state.uploadFiles(Array.from(e.dataTransfer.files));
  });
  section.querySelector(".fm-new-win").onclick = () => createFileManagerWindow(state.path);
  section.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.onclick = () => state.load(btn.dataset.nav);
  });
  tableWrap.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(e.clientX, e.clientY, [
      { label: `📁 ${t("newFolder")}`, action: () => { runtime.activeFileMgrId = winId; openCreateModal("folder"); } },
      { label: `📄 ${t("newFile")}`, action: () => { runtime.activeFileMgrId = winId; openCreateModal("file"); } },
      { sep: true },
      { label: t("refresh"), action: () => state.load(state.path) },
    ]);
  };

  openWindow(winId);
  state.load(initialPath);
  return state;
}
