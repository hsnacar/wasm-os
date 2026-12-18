// ============================================================
// Core Window Manager: Focus, Drag, Resize, Snap & Tiling
// ============================================================
import { runtime } from "./state.js";
import { t } from "./i18n.js";

let topZ = 20;
const windowHooks = new Map(); // winId -> { onOpen?: fn, onClose?: fn }

export function registerWindowHook(winId, hooks) {
  windowHooks.set(winId, { ...(windowHooks.get(winId) || {}), ...hooks });
}

export function focusWindow(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  document.querySelectorAll(".os-window").forEach((w) => w.classList.remove("active-win"));
  topZ += 1;
  win.style.zIndex = topZ;
  win.classList.add("active-win");
  runtime.activeWinId = winId;
  if (runtime.fileManagers.has(winId)) runtime.activeFileMgrId = winId;

  const titleEl = win.querySelector(".win-title");
  const label = document.getElementById("active-app-label");
  if (label) label.textContent = titleEl ? titleEl.textContent.trim() : "WasmOS";
}

export function syncActiveAppLabel(winId) {
  if (runtime.activeWinId !== winId) return;
  const win = document.getElementById(winId);
  const titleEl = win?.querySelector(".win-title");
  const label = document.getElementById("active-app-label");
  if (label) label.textContent = titleEl ? titleEl.textContent.trim() : "WasmOS";
}

export function openWindow(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  win.style.display = "flex";
  focusWindow(winId);
  updateDockState();
  windowHooks.get(winId)?.onOpen?.(win);
}

export function closeWindow(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  windowHooks.get(winId)?.onClose?.(win);
  win.style.display = "none";
  win.classList.remove("active-win");
  updateDockState();

  const visible = Array.from(document.querySelectorAll(".os-window")).filter((w) => w.style.display !== "none");
  if (visible.length === 0) {
    runtime.activeWinId = null;
    const label = document.getElementById("active-app-label");
    if (label) label.textContent = t("desktop");
  } else {
    visible.sort((a, b) => Number(b.style.zIndex || 0) - Number(a.style.zIndex || 0));
    focusWindow(visible[0].id);
  }
}

export function toggleMaximize(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  win.classList.toggle("maximized");
  focusWindow(winId);
}

export function updateDockState() {
  document.querySelectorAll(".dock-item[data-dock]").forEach((btn) => {
    const win = document.getElementById(btn.dataset.dock);
    btn.classList.toggle("running", Boolean(win && win.style.display !== "none"));
  });
  const anyFilesOpen = Array.from(runtime.fileManagers.keys()).some((id) => {
    const w = document.getElementById(id);
    return w && w.style.display !== "none";
  });
  document.getElementById("dock-new-files")?.classList.toggle("running", anyFilesOpen);
}

export function bindWindowBehaviors(win) {
  win.addEventListener("mousedown", () => focusWindow(win.id));

  const bar = win.querySelector(".win-titlebar");
  if (bar) {
    bar.addEventListener("dblclick", (e) => {
      if (e.target.closest(".win-controls")) return;
      toggleMaximize(win.id);
    });
    bar.addEventListener("mousedown", (e) => {
      if (e.target.closest(".win-controls")) return;
      if (win.classList.contains("maximized")) return;
      focusWindow(win.id);
      const startX = e.clientX;
      const startY = e.clientY;
      const origLeft = win.offsetLeft;
      const origTop = win.offsetTop;

      const onMove = (ev) => {
        win.style.left = `${Math.max(0, origLeft + ev.clientX - startX)}px`;
        win.style.top = `${Math.max(0, origTop + ev.clientY - startY)}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  const resize = win.querySelector(".win-resize");
  if (resize) {
    resize.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      if (win.classList.contains("maximized")) return;
      focusWindow(win.id);
      const startX = e.clientX;
      const startY = e.clientY;
      const origW = win.offsetWidth;
      const origH = win.offsetHeight;

      const onMove = (ev) => {
        win.style.width = `${Math.max(340, origW + ev.clientX - startX)}px`;
        win.style.height = `${Math.max(240, origH + ev.clientY - startY)}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  win.querySelector(".win-close")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeWindow(win.id);
  });
  win.querySelector(".win-min")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeWindow(win.id);
  });
  win.querySelector(".win-max")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMaximize(win.id);
  });
}

export function getDesktopBounds() {
  const desktop = document.getElementById("desktop");
  const leftPad = 108;
  const bottomPad = 72;
  const gap = 10;
  return {
    x: leftPad,
    y: 12,
    w: Math.max(400, desktop.clientWidth - leftPad - 14),
    h: Math.max(300, desktop.clientHeight - bottomPad - 12),
    gap,
  };
}

export function snapActiveWindow(side) {
  const win = runtime.activeWinId ? document.getElementById(runtime.activeWinId) : null;
  if (!win || win.style.display === "none") return;
  win.classList.remove("maximized");
  const b = getDesktopBounds();
  const halfW = Math.floor((b.w - b.gap) / 2);
  win.style.top = `${b.y}px`;
  win.style.height = `${b.h}px`;
  win.style.width = `${halfW}px`;
  win.style.left = side === "left" ? `${b.x}px` : `${b.x + halfW + b.gap}px`;
  focusWindow(win.id);
}

export function tileAllWindows() {
  const visible = Array.from(document.querySelectorAll(".os-window")).filter((w) => w.style.display !== "none");
  if (visible.length === 0) return;

  const b = getDesktopBounds();
  const count = visible.length;
  const cols = count === 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const cellW = Math.floor((b.w - b.gap * (cols - 1)) / cols);
  const cellH = Math.floor((b.h - b.gap * (rows - 1)) / rows);

  visible.forEach((win, idx) => {
    win.classList.remove("maximized");
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const isLastOdd = idx === count - 1 && count % cols !== 0 && cols === 2;
    const w = isLastOdd ? b.w : cellW;
    win.style.left = `${b.x + col * (cellW + b.gap)}px`;
    win.style.top = `${b.y + row * (cellH + b.gap)}px`;
    win.style.width = `${w}px`;
    win.style.height = `${cellH}px`;
  });
  updateDockState();
}
