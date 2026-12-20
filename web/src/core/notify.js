// ============================================================
// Core: OS Toast Notification Center
// ============================================================
import { escapeHtml } from "./state.js";

const TYPE_ICONS = {
  info: "ℹ️",
  success: "✅",
  warn: "⚠️",
  error: "⛔",
};

function ensureToastContainer() {
  let el = document.getElementById("os-toast-container");
  if (!el) {
    el = document.createElement("div");
    el.id = "os-toast-container";
    el.className = "os-toast-container";
    document.body.appendChild(el);
  }
  return el;
}

/**
 * Show a non-blocking OS toast notification in the top-right corner.
 * @param {string} message
 * @param {"info"|"success"|"warn"|"error"} type
 * @param {string} [title]
 * @param {number} [durationMs]
 */
export function showNotification(message, type = "info", title = "", durationMs = 4200) {
  if (!message) return;
  const container = ensureToastContainer();
  const toast = document.createElement("div");
  toast.className = `os-toast os-toast-${type}`;
  const icon = TYPE_ICONS[type] || TYPE_ICONS.info;
  const titleHtml = title ? `<div class="os-toast-title">${escapeHtml(title)}</div>` : "";
  toast.innerHTML = `
    <span class="os-toast-icon">${icon}</span>
    <div class="os-toast-body">
      ${titleHtml}
      <div class="os-toast-msg">${escapeHtml(String(message))}</div>
    </div>
    <button class="os-toast-close" type="button" aria-label="Close">×</button>
  `;

  const remove = () => {
    toast.classList.add("os-toast-hide");
    setTimeout(() => toast.remove(), 220);
  };
  toast.querySelector(".os-toast-close")?.addEventListener("click", remove);
  container.appendChild(toast);

  // Keep at most 5 visible toasts
  while (container.children.length > 5) {
    container.firstElementChild?.remove();
  }
  if (durationMs > 0) {
    setTimeout(remove, durationMs);
  }
}
