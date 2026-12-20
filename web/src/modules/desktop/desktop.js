// ============================================================
// Module: Desktop, Topbar, Dock, Context Menu & OS Modals
// ============================================================
import { apiUrl, apiHeaders } from "../../core/api.js";
import { t, getLang, setLang } from "../../core/i18n.js";
import { runtime, escapeHtml, formatBytes, getIsSuperUser } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { bindLinuxNameInput, validateLinuxName } from "../../core/validate.js";
import { getWasm, readWasmOutput } from "../../core/wasm.js";
import { openWindow, closeWindow, focusWindow, snapActiveWindow, tileAllWindows } from "../../core/windowManager.js";
import { inspectFile } from "../inspector/inspector.js";
import { openLogSourceInViewer } from "../logs/logs.js";
import { loadLiveMetrics } from "../monitor/monitor.js";

let createMode = "file";
let pendingDeletePath = null;
let pendingRenamePath = null;
let chmodTargetPath = null;
let onCreateFileManager = null;

export function setFileManagerLauncher(fn) {
  onCreateFileManager = fn;
}

export function refreshAllFileManagers() {
  runtime.fileManagers.forEach((fm) => {
    const win = document.getElementById(fm.id);
    if (!win || win.style.display === "none") return;
    if (fm.isSearchResults && fm.filter) fm.findRecursive(fm.filter);
    else fm.load(fm.path);
  });
}

export function updateClock() {
  const now = new Date();
  const locale = getLang() === "tr" ? "tr-TR" : "en-US";
  const el = document.getElementById("os-clock");
  if (el) {
    el.textContent = now.toLocaleString(locale, {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
}

export function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

export function syncFullscreenLabel() {
  const dockFs = document.getElementById("dock-fullscreen");
  if (dockFs) {
    dockFs.title = document.fullscreenElement ? t("exitFullscreen") : t("fullscreen");
  }
}

export function toggleControlCenter(force) {
  const cc = document.getElementById("control-center");
  const show = typeof force === "boolean" ? force : cc.style.display === "none";
  cc.style.display = show ? "flex" : "none";
}

// ---- Context Menu ----
export function hideContextMenu() {
  const menu = document.getElementById("context-menu");
  if (menu) menu.style.display = "none";
}

export function showContextMenu(x, y, items) {
  const menu = document.getElementById("context-menu");
  menu.innerHTML = "";
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "ctx-sep";
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.className = `ctx-item ${item.danger ? "danger" : ""}`;
    btn.textContent = item.label;
    btn.onclick = () => {
      hideContextMenu();
      item.action();
    };
    menu.appendChild(btn);
  }
  menu.style.display = "flex";
  const mw = menu.offsetWidth || 190;
  const mh = menu.offsetHeight || 180;
  menu.style.left = `${Math.min(x, window.innerWidth - mw - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - mh - 8)}px`;
}

let chmodOrigOwner = "";
let chmodOrigGroup = "";

export function openItemContextMenu(x, y, winId, state, item) {
  const items = [
    {
      label: item.isDir ? `📂 ${t("ctxOpen")}` : `🔬 ${t("ctxInspect")}`,
      action: () => (item.isDir ? state.load(item.path) : inspectFile(item.path)),
    },
    {
      label: `ⓘ ${t("infoBtn")}`,
      action: () => openInfoModal(item.path),
    },
    ...(item.name.toLowerCase().endsWith(".log")
      ? [{ label: `📜 ${t("tailLogMenu")}`, action: () => openLogSourceInViewer(item.path) }]
      : []),
    { sep: true },
    {
      label: `🔐 ${t("ctxPerms")}`,
      action: () => {
        runtime.activeFileMgrId = winId;
        openChmodModal(item.path, item.modeInt, item.owner || "", item.group || "");
      },
    },
    {
      label: `✏️ ${t("renameTitle")}`,
      action: () => {
        runtime.activeFileMgrId = winId;
        openRenameModal(item.path, item.name);
      },
    },
  ];
  if (!item.isDir) {
    items.push({
      label: `⬇ ${t("ctxDownload")}`,
      action: () => {
        const a = document.createElement("a");
        a.href = apiUrl(`/api/file?path=${encodeURIComponent(item.path)}`);
        a.download = item.name;
        a.click();
      },
    });
  }
  items.push({
    label: `📦 ${t("zipBtn")}`,
    action: () => runZipAction("/api/zip", item.path),
  });
  if (!item.isDir && item.name.toLowerCase().endsWith(".zip")) {
    items.push({
      label: `📂 ${t("unzipBtn")}`,
      action: () => runZipAction("/api/unzip", item.path),
    });
  }
  items.push(
    { sep: true },
    {
      label: `🗑 ${t("deleteBtn")}`,
      danger: true,
      action: () => {
        runtime.activeFileMgrId = winId;
        deleteEntry(item.path, item.name);
      },
    }
  );
  showContextMenu(x, y, items);
}

// ---- Modals ----
export function openCreateModal(mode) {
  createMode = mode;
  const fm = runtime.fileManagers.get(runtime.activeFileMgrId);
  const basePath = fm ? fm.path : "/";
  document.getElementById("create-modal-title").textContent =
    mode === "folder" ? t("newFolderTitle") : t("newFileTitle");
  document.getElementById("create-modal-path").textContent = basePath;
  const nameInput = document.getElementById("create-name-input");
  const contentInput = document.getElementById("create-content-input");
  nameInput.value = "";
  nameInput.placeholder = mode === "folder" ? "new-folder" : "notes.txt";
  contentInput.value = mode === "file" ? t("defaultFileContent") : "";
  document.getElementById("create-content-wrap").style.display = mode === "file" ? "block" : "none";
  document.getElementById("create-error").textContent = "";
  document.getElementById("create-modal").style.display = "flex";
  setTimeout(() => nameInput.focus(), 20);
}

async function submitCreateModal() {
  const name = document.getElementById("create-name-input").value.trim();
  const errEl = document.getElementById("create-error");
  if (!name) {
    errEl.textContent = t("enterNameErr");
    return;
  }
  const fm = runtime.fileManagers.get(runtime.activeFileMgrId);
  const basePath = fm ? fm.path : "/";
  const fullPath = basePath === "/" ? `/${name}` : `${basePath}/${name}`;
  const endpoint = createMode === "folder" ? "/api/mkdir" : "/api/touch";
  const payload =
    createMode === "folder"
      ? { path: fullPath }
      : { path: fullPath, content: document.getElementById("create-content-input").value };

  const res = await fetch(apiUrl(endpoint), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    errEl.textContent = (await res.json()).error || "Error";
    return;
  }
  document.getElementById("create-modal").style.display = "none";
  refreshAllFileManagers();
  if (createMode === "file") inspectFile(fullPath);
}

export function deleteEntry(path, name) {
  pendingDeletePath = path;
  document.getElementById("delete-target-name").textContent = name;
  document.getElementById("delete-modal").style.display = "flex";
}

async function confirmDelete() {
  if (!pendingDeletePath) return;
  await fetch(apiUrl("/api/delete"), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ path: pendingDeletePath }),
  });
  document.getElementById("delete-modal").style.display = "none";
  pendingDeletePath = null;
  refreshAllFileManagers();
}

export function openRenameModal(path, name) {
  pendingRenamePath = path;
  document.getElementById("rename-old-name").textContent = name;
  const input = document.getElementById("rename-new-input");
  input.value = name;
  document.getElementById("rename-error").textContent = "";
  document.getElementById("rename-modal").style.display = "flex";
  setTimeout(() => {
    input.focus();
    input.select();
  }, 20);
}

async function submitRenameModal() {
  const newName = document.getElementById("rename-new-input").value.trim();
  const errEl = document.getElementById("rename-error");
  if (!newName || newName.includes("/")) {
    errEl.textContent = t("enterNameErr");
    return;
  }
  const parent = pendingRenamePath.substring(0, pendingRenamePath.lastIndexOf("/")) || "";
  const newPath = `${parent}/${newName}`;
  const res = await fetch(apiUrl("/api/rename"), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ oldPath: pendingRenamePath, newPath }),
  });
  if (!res.ok) {
    errEl.textContent = (await res.json()).error || "Error";
    return;
  }
  document.getElementById("rename-modal").style.display = "none";
  pendingRenamePath = null;
  refreshAllFileManagers();
}

export function openChmodModal(path, modeInt, owner = "", group = "") {
  chmodTargetPath = path;
  chmodOrigOwner = owner || "";
  chmodOrigGroup = group || "";
  document.getElementById("chmod-target").textContent = path;
  document.querySelectorAll(".chmod-grid input[type=checkbox]").forEach((cb) => {
    const bit = Number(cb.dataset.bit);
    cb.checked = (modeInt & bit) !== 0;
  });
  const ownerInput = document.getElementById("chmod-owner-input");
  const groupInput = document.getElementById("chmod-group-input");
  const recInput = document.getElementById("chmod-recursive");
  const isSuper = getIsSuperUser();
  if (ownerInput) {
    ownerInput.value = chmodOrigOwner;
    ownerInput.disabled = !isSuper;
  }
  if (groupInput) {
    groupInput.value = chmodOrigGroup;
    groupInput.disabled = !isSuper;
  }
  if (recInput) recInput.checked = false;
  updateChmodPreview();
  loadChmodACL(path);
  document.getElementById("chmod-modal").style.display = "flex";
}

async function loadChmodACL(path) {
  const listEl = document.getElementById("chmod-acl-list");
  if (!listEl) return;
  listEl.innerHTML = `<span style="color:var(--muted);">...</span>`;
  try {
    const res = await fetch(apiUrl(`/api/fs/acl?path=${encodeURIComponent(path)}`), { headers: apiHeaders() });
    const data = await res.json();
    if (!data.available) {
      listEl.innerHTML = `<span style="color:var(--muted);">${escapeHtml(data.raw || "ACL bu sistemde desteklenmiyor")}</span>`;
      return;
    }
    const entries = data.entries || [];
    if (entries.length === 0) {
      listEl.innerHTML = `<span style="color:var(--muted);">Özel ACL kuralı yok.</span>`;
      return;
    }
    listEl.innerHTML = "";
    for (const ent of entries) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:2px 0;";
      row.innerHTML = `<span><code>${escapeHtml(ent.type)}:${escapeHtml(ent.name)}</code> → <strong>${escapeHtml(ent.perms)}</strong></span>`;
      if (getIsSuperUser()) {
        const del = document.createElement("button");
        del.className = "btn btn-sm btn-danger";
        del.textContent = "×";
        del.style.padding = "0 6px";
        del.onclick = async () => {
          await fetch(apiUrl("/api/fs/acl"), {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ path: chmodTargetPath, type: ent.type, name: ent.name, remove: true }),
          });
          loadChmodACL(chmodTargetPath);
        };
        row.appendChild(del);
      }
      listEl.appendChild(row);
    }
  } catch {
    listEl.innerHTML = `<span style="color:var(--muted);">-</span>`;
  }
}

function updateChmodPreview() {
  let mode = 0;
  document.querySelectorAll(".chmod-grid input[type=checkbox]").forEach((cb) => {
    if (cb.checked) mode |= Number(cb.dataset.bit);
  });
  const wasm = getWasm();
  if (wasm) {
    wasm.describe_mode(mode);
    const info = JSON.parse(readWasmOutput());
    document.getElementById("chmod-octal").textContent = info.octal;
    document.getElementById("chmod-symbolic").textContent = info.symbolic;
    document.getElementById("chmod-warning").textContent = info.warning;
  }
}

async function applyChmod() {
  const mode = document.getElementById("chmod-octal").textContent;
  const recursive = Boolean(document.getElementById("chmod-recursive")?.checked);
  const res = await fetch(apiUrl("/api/chmod"), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ path: chmodTargetPath, mode, recursive }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    showNotification(err.error || "chmod başarısız", "error");
    return;
  }
  const ownerInput = document.getElementById("chmod-owner-input");
  const groupInput = document.getElementById("chmod-group-input");
  const newOwner = ownerInput ? ownerInput.value.trim() : "";
  const newGroup = groupInput ? groupInput.value.trim() : "";
  if (getIsSuperUser() && (newOwner !== chmodOrigOwner || newGroup !== chmodOrigGroup) && (newOwner || newGroup)) {
    if (newOwner && !validateLinuxName(newOwner, "Sahip (Owner)").ok) {
      showNotification("Geçersiz sahip adı.", "warn");
      return;
    }
    if (newGroup && !validateLinuxName(newGroup, "Grup (Group)").ok) {
      showNotification("Geçersiz grup adı.", "warn");
      return;
    }
    const cres = await fetch(apiUrl("/api/fs/chown"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ path: chmodTargetPath, owner: newOwner, group: newGroup, recursive }),
    });
    if (!cres.ok) {
      const err = await cres.json().catch(() => ({}));
      showNotification(err.error || "chown başarısız", "error");
      return;
    }
  }
  showNotification("İzin ve sahiplik güncellendi.", "success");
  document.getElementById("chmod-modal").style.display = "none";
  refreshAllFileManagers();
}

export function confirmOverwrite(filename) {
  return new Promise((resolve) => {
    document.getElementById("overwrite-filename").textContent = filename;
    const modal = document.getElementById("overwrite-modal");
    modal.style.display = "flex";
    const done = (val) => {
      modal.style.display = "none";
      resolve(val);
    };
    document.getElementById("overwrite-cancel").onclick = () => done(false);
    document.getElementById("overwrite-confirm").onclick = () => done(true);
  });
}

async function runZipAction(endpoint, path) {
  const res = await fetch(apiUrl(endpoint), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    showNotification(err.error || "Operation failed", "error");
    return;
  }
  refreshAllFileManagers();
}

async function openInfoModal(path) {
  const res = await fetch(apiUrl(`/api/info?path=${encodeURIComponent(path)}`), { headers: apiHeaders() });
  if (!res.ok) return;
  const info = await res.json();
  document.getElementById("info-modal-title").textContent = `${info.name || "/"} — ${t("infoBtn")}`;
  const modified = new Date(info.modTime * 1000).toLocaleString(getLang() === "tr" ? "tr-TR" : "en-US");
  let html = `${t("locationLabel")} <strong>${escapeHtml(info.path)}</strong><br>`;
  html += `${t("colPerms")}: <strong>${escapeHtml(info.modeOctal)}</strong><br>`;
  if (info.isDir) {
    html += `${t("subfoldersWord")}: <strong>${info.dirCount}</strong><br>`;
    html += `${t("filesWord")}: <strong>${info.fileCount}</strong><br>`;
  }
  html += `${t("colSize")}: <strong>${formatBytes(info.totalSize)}</strong><br>`;
  html += `Modified: <strong>${escapeHtml(modified)}</strong>`;
  document.getElementById("info-modal-body").innerHTML = html;
  document.getElementById("info-modal").style.display = "flex";
}

function selectDesktopIcon(el) {
  document.querySelectorAll(".desktop-icon").forEach((d) => d.classList.remove("selected"));
  if (el) el.classList.add("selected");
}

export function initDesktopModule() {
  runtime.onLanguageChange.push(() => {
    syncFullscreenLabel();
    updateClock();
  });

  document.getElementById("dock-fullscreen").onclick = toggleFullscreen;
  document.addEventListener("fullscreenchange", syncFullscreenLabel);

  document.getElementById("btn-lang").onclick = () => {
    setLang(getLang() === "tr" ? "en" : "tr");
  };

  document.getElementById("btn-control-center").onclick = (e) => {
    e.stopPropagation();
    toggleControlCenter();
  };
  document.addEventListener("click", (e) => {
    const cc = document.getElementById("control-center");
    if (cc.style.display !== "none" && !e.target.closest("#control-center") && !e.target.closest("#btn-control-center")) {
      toggleControlCenter(false);
    }
  });

  document.getElementById("cc-new-files").onclick = () => {
    toggleControlCenter(false);
    onCreateFileManager?.("/");
  };
  document.getElementById("cc-open-monitor").onclick = () => {
    toggleControlCenter(false);
    openWindow("win-monitor");
  };
  document.getElementById("cc-copy-mcp").onclick = async () => {
    const cfg = JSON.stringify({ mcpServers: { wasmos: { url: `${window.location.origin}/mcp` } } }, null, 2);
    try { await navigator.clipboard.writeText(cfg); } catch {}
    const btn = document.getElementById("cc-copy-mcp");
    btn.textContent = t("mcpCopied");
    setTimeout(() => { btn.textContent = t("copyMcpBtn"); }, 1800);
  };

  document.getElementById("btn-snap-left").onclick = () => snapActiveWindow("left");
  document.getElementById("btn-snap-right").onclick = () => snapActiveWindow("right");
  document.getElementById("btn-tile-all").onclick = tileAllWindows;
  document.getElementById("dock-tile").onclick = tileAllWindows;

  document.getElementById("btn-activities").onclick = () => onCreateFileManager?.("/");
  document.getElementById("dock-new-files").onclick = () => {
    const closed = Array.from(runtime.fileManagers.keys()).find((id) => document.getElementById(id).style.display === "none");
    if (closed) openWindow(closed);
    else onCreateFileManager?.("/");
  };

  const desktop = document.getElementById("desktop");
  desktop.addEventListener("click", (e) => {
    if (!e.target.closest(".desktop-icon")) selectDesktopIcon(null);
  });
  desktop.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".os-window")) return;
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      {
        label: `📁 ${t("newFolder")}`,
        action: () => {
          if (!runtime.activeFileMgrId || !runtime.fileManagers.has(runtime.activeFileMgrId)) onCreateFileManager?.("/");
          openCreateModal("folder");
        },
      },
      {
        label: `📄 ${t("newFile")}`,
        action: () => {
          if (!runtime.activeFileMgrId || !runtime.fileManagers.has(runtime.activeFileMgrId)) onCreateFileManager?.("/");
          openCreateModal("file");
        },
      },
      { sep: true },
      { label: `>_ ${t("ctxOpenTerm")}`, action: () => openWindow("win-terminal") },
      { label: t("tileAll"), action: tileAllWindows },
      { sep: true },
      { label: `ⓘ ${t("ctxSysInfo")}`, action: () => openWindow("win-monitor") },
      { label: t("refresh"), action: () => { refreshAllFileManagers(); loadLiveMetrics(); } },
    ]);
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#context-menu")) hideContextMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideContextMenu();
  });

  const filesIcon = document.getElementById("icon-open-files");
  filesIcon.onclick = () => selectDesktopIcon(filesIcon);
  filesIcon.ondblclick = () => onCreateFileManager?.("/");

  document.querySelectorAll(".desktop-icon[data-open]").forEach((btn) => {
    btn.onclick = () => selectDesktopIcon(btn);
    btn.ondblclick = () => openWindow(btn.dataset.open);
  });

  document.querySelectorAll("[data-dock]").forEach((btn) => {
    btn.onclick = () => {
      const win = document.getElementById(btn.dataset.dock);
      if (win.style.display === "none") openWindow(btn.dataset.dock);
      else if (!win.classList.contains("active-win")) focusWindow(btn.dataset.dock);
      else closeWindow(btn.dataset.dock);
    };
  });

  // Modal bindings
  document.querySelectorAll(".chmod-grid input[type=checkbox]").forEach((cb) => {
    cb.onchange = updateChmodPreview;
  });
  document.getElementById("chmod-cancel").onclick = () => {
    document.getElementById("chmod-modal").style.display = "none";
  };
  document.getElementById("chmod-apply").onclick = applyChmod;
  document.getElementById("btn-toggle-chmod-acl")?.addEventListener("click", () => {
    const w = document.getElementById("chmod-acl-wrap");
    if (w) w.style.display = w.style.display === "none" ? "block" : "none";
  });
  const aclAddBtn = document.getElementById("chmod-acl-add");
  if (aclAddBtn) {
    aclAddBtn.onclick = async () => {
      const type = document.getElementById("chmod-acl-type").value;
      const name = document.getElementById("chmod-acl-name").value.trim();
      const perms = document.getElementById("chmod-acl-perms").value;
      if (!name) return;
      const res = await fetch(apiUrl("/api/fs/acl"), {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ path: chmodTargetPath, type, name, perms }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showNotification(err.error || "ACL eklenemedi", "error");
        return;
      }
      document.getElementById("chmod-acl-name").value = "";
      showNotification("ACL kuralı eklendi.", "success");
      loadChmodACL(chmodTargetPath);
    };
  }
  bindLinuxNameInput(document.getElementById("chmod-owner-input"), "Sahip");
  bindLinuxNameInput(document.getElementById("chmod-group-input"), "Grup");
  bindLinuxNameInput(document.getElementById("chmod-acl-name"), "ACL Kullanıcı/Grup");

  document.getElementById("create-cancel").onclick = () => {
    document.getElementById("create-modal").style.display = "none";
  };
  document.getElementById("create-confirm").onclick = submitCreateModal;
  document.getElementById("create-name-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitCreateModal();
  });

  document.getElementById("delete-cancel").onclick = () => {
    document.getElementById("delete-modal").style.display = "none";
  };
  document.getElementById("delete-confirm").onclick = confirmDelete;

  document.getElementById("rename-cancel").onclick = () => {
    document.getElementById("rename-modal").style.display = "none";
  };
  document.getElementById("rename-confirm").onclick = submitRenameModal;
  document.getElementById("rename-new-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitRenameModal();
  });
  document.getElementById("info-close").onclick = () => {
    document.getElementById("info-modal").style.display = "none";
  };

  updateClock();
  setInterval(updateClock, 15000);
}
