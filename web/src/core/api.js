// ============================================================
// Core API Client Helper
// ============================================================
import { getActiveAccount } from "./state.js";

export function apiUrl(path) {
  const acc = getActiveAccount();
  const base = (acc?.endpoint || "").replace(/\/+$/, "");
  return `${base}${path}`;
}

export async function apiJson(path, body) {
  const res = await fetch(
    apiUrl(path),
    body !== undefined
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined
  );
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
