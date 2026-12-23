// ============================================================
// Reusable UI Component: Unified OS Window Shell
// ============================================================
import { bindWindowBehaviors, registerWindowHook } from "../core/windowManager.js";

/**
 * Creates a standardized .os-window element with:
 * - .win-titlebar (macOS traffic-light controls + title + spacer)
 * - optional .win-toolbar (via Toolbar component)
 * - body content
 * - optional .win-statusbar
 * - .win-resize handle
 *
 * Mounts into #desktop and binds drag, resize, focus, maximize, and close behaviors.
 */
export function createOsWindow({
  id,
  title = "",
  titleI18n = "",
  titleId = "",
  titleHtml = "",
  geometry = { top: 64, left: 160, width: 640, height: 480 },
  visible = false,
  toolbar = null,
  body = null,
  statusbar = null,
  onOpen = null,
  onClose = null,
} = {}) {
  const win = document.createElement("section");
  win.id = id;
  win.className = "os-window";
  win.style.top = `${geometry.top}px`;
  win.style.left = `${geometry.left}px`;
  win.style.width = `${geometry.width}px`;
  win.style.height = `${geometry.height}px`;
  win.style.display = visible ? "flex" : "none";

  // 1. Unified Titlebar
  const titlebar = document.createElement("div");
  titlebar.className = "win-titlebar";
  titlebar.dataset.drag = id;
  titlebar.innerHTML = `
    <div class="win-controls">
      <button class="win-btn win-close" data-i18n-title="closeBtn" title="Kapat"></button>
      <button class="win-btn win-min" data-i18n-title="minimizeBtn" title="Küçült"></button>
      <button class="win-btn win-max" data-i18n-title="maximizeBtn" title="Büyüt"></button>
    </div>
    <div class="win-title"${titleId ? ` id="${titleId}"` : ""}></div>
    <div class="win-spacer"></div>
  `;

  const titleEl = titlebar.querySelector(".win-title");
  if (titleHtml) {
    titleEl.innerHTML = titleHtml;
  } else if (titleI18n) {
    const sp = document.createElement("span");
    sp.dataset.i18n = titleI18n;
    sp.textContent = title;
    titleEl.appendChild(sp);
  } else {
    titleEl.textContent = title;
  }

  win.appendChild(titlebar);

  // 2. Optional Unified Toolbar
  if (toolbar) {
    if (Array.isArray(toolbar)) {
      for (const tb of toolbar) {
        if (tb) win.appendChild(tb);
      }
    } else {
      win.appendChild(toolbar);
    }
  }

  // 3. Window Body
  if (typeof body === "string") {
    const wrap = document.createElement("div");
    wrap.innerHTML = body.trim();
    while (wrap.firstElementChild) {
      win.appendChild(wrap.firstElementChild);
    }
  } else if (Array.isArray(body)) {
    for (const el of body) {
      if (el) win.appendChild(el);
    }
  } else if (body instanceof HTMLElement) {
    win.appendChild(body);
  }

  // 4. Optional Unified Statusbar
  if (statusbar) {
    win.appendChild(statusbar);
  }

  // 5. Unified Resize Handle
  const resize = document.createElement("div");
  resize.className = "win-resize";
  resize.dataset.resize = id;
  win.appendChild(resize);

  // Mount into #desktop
  const desktop = document.getElementById("desktop");
  if (desktop) desktop.appendChild(win);

  // Register lifecycle hooks & bind behaviors
  if (onOpen || onClose) {
    registerWindowHook(id, { onOpen, onClose });
  }
  bindWindowBehaviors(win);

  return win;
}
