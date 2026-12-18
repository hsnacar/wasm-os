// ============================================================
// Core API Client Helper
// ============================================================
import { getActiveAccount } from "./state.js";

export function apiUrl(path) {
  const acc = getActiveAccount();
  let base = (acc?.endpoint || "").replace(/\/+$/, "");
  if (!base && acc?.type === "local" && window.location.port && window.location.port !== "8080") {
    base = `${window.location.protocol}//${window.location.hostname}:8080`;
  } else if (acc?.type === "remote" && acc?.tunnelPort) {
    base = `${window.location.protocol}//${window.location.hostname}:${acc.tunnelPort}`;
  }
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
