// ============================================================
// Core API Client Helper
// ============================================================
import { getActiveAccount, getActiveLinuxUser } from "./state.js";

export function apiUrl(path) {
  const acc = getActiveAccount();
  let base = (acc?.endpoint || "").replace(/\/+$/, "");
  if (!base && acc?.type === "remote" && acc?.tunnelPort) {
    base = `${window.location.protocol}//${window.location.hostname}:${acc.tunnelPort}`;
  }
  return `${base}${path}`;
}

export function apiHeaders(extra = {}) {
  const u = getActiveLinuxUser();
  return u ? { ...extra, "X-Wasmos-User": u } : { ...extra };
}

export async function apiJson(path, body) {
  const res = await fetch(
    apiUrl(path),
    body !== undefined
      ? {
          method: "POST",
          headers: apiHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(body),
        }
      : { headers: apiHeaders() }
  );
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
