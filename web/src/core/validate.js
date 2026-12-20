// ============================================================
// Core: Input Validation & Real-Time Sanitization Helpers
// ============================================================
import { showNotification } from "./notify.js";

const LINUX_NAME_RE = /^[a-z_][a-z0-9_-]{0,30}$/;
const INTEGER_ONLY_RE = /^\d+$/;
const HOST_RE = /^[a-zA-Z0-9._:-]+$/;

function setInputWarning(input, msg) {
  if (!input) return;
  input.classList.toggle("input-invalid", Boolean(msg));
  let hint = input.parentElement?.querySelector(".input-val-hint");
  if (!msg) {
    if (hint) hint.remove();
    return;
  }
  if (!hint && input.parentElement) {
    hint = document.createElement("div");
    hint.className = "input-val-hint";
    input.insertAdjacentElement("afterend", hint);
  }
  if (hint) hint.textContent = msg;
}

/**
 * Validate a strict integer input (rejects spaces, commas, dots, $, letters).
 */
export function validateIntValue(raw, { min = 0, max = 999999999, label = "Değer", allowEmpty = false } = {}) {
  const s = String(raw ?? "");
  if (s.trim() === "") {
    return allowEmpty ? { ok: true, value: 0 } : { ok: false, error: `${label} boş bırakılamaz.` };
  }
  if (/[\s.,$€₺a-zA-Z]/.test(s) || !INTEGER_ONLY_RE.test(s)) {
    return { ok: false, error: `${label} yalnızca rakamlardan oluşmalıdır (boşluk, virgül, nokta veya sembol kullanılamaz).` };
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    return { ok: false, error: `${label} ${min} ile ${max} arasında olmalıdır.` };
  }
  return { ok: true, value: n };
}

/**
 * Validate Linux username or group name (`^[a-z_][a-z0-9_-]{0,30}$`).
 */
export function validateLinuxName(raw, label = "Kullanıcı / Grup adı") {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: false, error: `${label} boş bırakılamaz.` };
  if (!LINUX_NAME_RE.test(s)) {
    return { ok: false, error: `${label} yalnızca küçük harf, rakam, '_' ve '-' içerebilir (boşluk, nokta, '$' kullanılamaz).` };
  }
  return { ok: true, value: s };
}

/**
 * Validate hostname or IP (no spaces, $, commas, etc.).
 */
export function validateHost(raw, label = "Sunucu / IP") {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: false, error: `${label} boş bırakılamaz.` };
  if (!HOST_RE.test(s)) {
    return { ok: false, error: `${label} geçersiz karakter içeriyor (boşluk, virgül veya '$' kullanılamaz).` };
  }
  return { ok: true, value: s };
}

/**
 * Attach live keystroke/input validation & sanitization to an integer input.
 */
export function bindStrictIntInput(input, opts = {}) {
  if (!input || input.dataset.valBound === "1") return;
  input.dataset.valBound = "1";
  input.setAttribute("inputmode", "numeric");

  input.addEventListener("input", () => {
    const raw = input.value;
    if (raw === "") {
      setInputWarning(input, opts.allowEmpty ? "" : `${opts.label || "Değer"} gereklidir.`);
      return;
    }
    if (/[^\d]/.test(raw)) {
      const cleaned = raw.replace(/[^\d]/g, "");
      input.value = cleaned;
      const msg = `${opts.label || "Bu alan"} için yalnızca rakam girebilirsiniz (boşluk, virgül, nokta, '$' engellendi).`;
      setInputWarning(input, msg);
      showNotification(msg, "warn", "Geçersiz Karakter", 2600);
      return;
    }
    const res = validateIntValue(raw, opts);
    setInputWarning(input, res.ok ? "" : res.error);
  });
}

/**
 * Attach live validation to a Linux user/group name input.
 */
export function bindLinuxNameInput(input, label = "Ad") {
  if (!input || input.dataset.valBound === "1") return;
  input.dataset.valBound = "1";
  input.addEventListener("input", () => {
    const raw = input.value;
    if (!raw) {
      setInputWarning(input, "");
      return;
    }
    const res = validateLinuxName(raw, label);
    setInputWarning(input, res.ok ? "" : res.error);
  });
}

/**
 * Attach live validation to a host/IP input.
 */
export function bindHostInput(input, label = "Sunucu / IP") {
  if (!input || input.dataset.valBound === "1") return;
  input.dataset.valBound = "1";
  input.addEventListener("input", () => {
    const raw = input.value;
    if (!raw) {
      setInputWarning(input, "");
      return;
    }
    const res = validateHost(raw, label);
    setInputWarning(input, res.ok ? "" : res.error);
  });
}
