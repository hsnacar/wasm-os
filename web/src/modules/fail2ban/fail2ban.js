// ============================================================
// Module: Fail2ban Intrusion Prevention Manager
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml, maskIP, maskIPsInText } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { closeWindow } from "../../core/windowManager.js";
import { t } from "../../core/i18n.js";

let f2bTab = "jails";

export function initFail2banModule() {
  const toolbar = createToolbar({
    groups: [
      {
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: t("f2bTabJails"), dataset: { f2btab: "jails" } },
          { type: "button", className: "tab", text: t("f2bTabLogs"), dataset: { f2btab: "logs" } },
        ],
      },
      {
        items: [
          {
            type: "button",
            id: "btn-f2b-toggle-ban",
            className: "btn btn-sm",
            text: t("f2bBanBtn"),
            onClick: () => {
              const f = document.getElementById("f2b-ban-form");
              if (f) f.style.display = f.style.display === "none" ? "block" : "none";
            },
          },
          {
            type: "button",
            id: "btn-f2b-refresh",
            className: "btn btn-sm",
            text: "↻ Yenile",
            onClick: () => (f2bTab === "logs" ? loadFail2banLogs() : loadFail2banStatus()),
          },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;gap:10px;padding:12px;height:100%;overflow:auto;">
      <div id="f2b-pane-jails" style="display:flex;flex-direction:column;gap:10px;">
        <div id="f2b-ban-form" class="monitor-card" style="display:none;">
          <h4 style="margin-top:0;">${t("f2bManualTitle")}</h4>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <select id="f2b-ban-jail" class="modal-input" style="width:150px;"></select>
            <input id="f2b-ban-ip" class="modal-input" type="text" placeholder="192.0.2.50" style="flex:1;min-width:150px;" />
            <button id="btn-f2b-ban-submit" class="btn btn-danger btn-sm" type="button">${t("f2bBanConfirm")}</button>
          </div>
        </div>
        <div id="f2b-jails-list" style="display:flex;flex-direction:column;gap:8px;">
          <div class="empty">${t("loading")}</div>
        </div>
      </div>

      <div id="f2b-pane-logs" style="display:none;flex:1;">
        <pre id="f2b-logs-pre" class="diag-pre" style="height:100%;max-height:360px;margin:0;">-</pre>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-fail2ban",
    title: "Fail2ban Koruma",
    titleI18n: "fail2banTitle",
    geometry: { top: 86, left: 245, width: 650, height: 460 },
    toolbar,
    body,
    onOpen: () => loadFail2banStatus(),
  });

  document.querySelectorAll("[data-f2btab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      f2bTab = btn.dataset.f2btab;
      document.querySelectorAll("[data-f2btab]").forEach((b) => b.classList.toggle("active", b === btn));
      const pj = document.getElementById("f2b-pane-jails");
      const pl = document.getElementById("f2b-pane-logs");
      if (pj) pj.style.display = f2bTab === "jails" ? "flex" : "none";
      if (pl) pl.style.display = f2bTab === "logs" ? "block" : "none";
      if (f2bTab === "logs") loadFail2banLogs();
      else loadFail2banStatus();
    });
  });

  document.getElementById("btn-f2b-ban-submit")?.addEventListener("click", async () => {
    const jail = document.getElementById("f2b-ban-jail")?.value || "";
    const ip = document.getElementById("f2b-ban-ip")?.value.trim() || "";
    if (!jail || !ip) {
      showNotification("Jail ve IP adresi gereklidir.", "warn");
      return;
    }
    const res = await fetch(apiUrl("/api/fail2ban/ban"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ jail, ip }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showNotification(data.error || t("f2bBanErr"), "error");
      return;
    }
    document.getElementById("f2b-ban-ip").value = "";
    document.getElementById("f2b-ban-form").style.display = "none";
    showNotification(`${ip} (${jail}) ${t("f2bBannedMsg")}`, "success");
    loadFail2banStatus();
  });

  checkFail2banAvailability();
}

export async function checkFail2banAvailability() {
  try {
    const res = await fetch(apiUrl("/api/fail2ban/status"), { headers: apiHeaders() });
    const data = res.ok ? await res.json() : { installed: false };
    const installed = Boolean(data.installed);
    document
      .querySelectorAll('[data-open="win-fail2ban"], [data-dock="win-fail2ban"], .cp-open-win[data-win="win-fail2ban"]')
      .forEach((el) => {
        el.style.display = installed ? "" : "none";
      });
    if (!installed && document.getElementById("win-fail2ban")?.style.display !== "none") {
      closeWindow("win-fail2ban");
    }
    return data;
  } catch {
    document
      .querySelectorAll('[data-open="win-fail2ban"], [data-dock="win-fail2ban"], .cp-open-win[data-win="win-fail2ban"]')
      .forEach((el) => {
        el.style.display = "none";
      });
    if (document.getElementById("win-fail2ban")?.style.display !== "none") {
      closeWindow("win-fail2ban");
    }
    return { installed: false };
  }
}

export async function loadFail2banStatus() {
  const listEl = document.getElementById("f2b-jails-list");
  const jailSel = document.getElementById("f2b-ban-jail");
  if (!listEl) return;

  const data = await checkFail2banAvailability();
  if (!data.installed) {
    listEl.innerHTML = `<div class="empty">${t("f2bNotInstalled")}</div>`;
    return;
  }
  if (data.error) {
    listEl.innerHTML = `<div class="empty">${escapeHtml(data.error)}</div>`;
    return;
  }

  const jails = data.jails || [];
  if (jailSel) {
    jailSel.innerHTML = jails.map((j) => `<option value="${escapeHtml(j.name)}">${escapeHtml(j.name)}</option>`).join("");
  }
  if (jails.length === 0) {
    listEl.innerHTML = `<div class="empty">${t("f2bNoJails")}</div>`;
    return;
  }

  listEl.innerHTML = "";
  for (const j of jails) {
    const card = document.createElement("div");
    card.className = "monitor-card";
    const ips = j.bannedIPs || [];
    const ipsHtml =
      ips.length === 0
        ? `<div class="subtitle-inline" style="margin-top:6px;">${t("f2bNoBanned")}</div>`
        : `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">` +
          ips
            .map(
              (ip) =>
                `<span class="port-badge pub" style="display:inline-flex;align-items:center;gap:6px;">
                  <code>${escapeHtml(maskIP(ip))}</code>
                  <button type="button" class="btn btn-sm f2b-unban-btn" data-jail="${escapeHtml(j.name)}" data-ip="${escapeHtml(ip)}" style="padding:0 5px;font-size:10px;">${t("f2bUnbanBtn")}</button>
                </span>`
            )
            .join("") +
          `</div>`;

    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>🛡️ ${escapeHtml(j.name)}</strong>
        <div style="display:flex;gap:6px;">
          <span class="perm-badge">${t("f2bActiveBanLabel")} <strong>${j.currentlyBanned}</strong></span>
          <span class="perm-badge">${t("f2bTotalBanLabel")} <strong>${j.totalBanned}</strong></span>
          <span class="perm-badge">${t("f2bFailedLabel")} <strong>${j.currentlyFailed}</strong></span>
        </div>
      </div>
      ${ipsHtml}
    `;

    card.querySelectorAll(".f2b-unban-btn").forEach((btn) => {
      btn.onclick = async () => {
        const jail = btn.dataset.jail;
        const ip = btn.dataset.ip;
        const res = await fetch(apiUrl("/api/fail2ban/unban"), {
          method: "POST",
          headers: apiHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ jail, ip }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) {
          showNotification(out.error || t("f2bUnbanErr"), "error");
          return;
        }
        showNotification(`${ip} (${jail}) ${t("f2bUnbannedMsg")}`, "success");
        loadFail2banStatus();
      };
    });
    listEl.appendChild(card);
  }
}

export async function loadFail2banLogs() {
  const pre = document.getElementById("f2b-logs-pre");
  if (!pre) return;
  try {
    const res = await fetch(apiUrl("/api/fail2ban/logs"), { headers: apiHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      pre.textContent = data.error || t("f2bLogErr");
      return;
    }
    pre.textContent = maskIPsInText((data.lines || []).join("\n")) || "-";
    pre.scrollTop = pre.scrollHeight;
  } catch {
    pre.textContent = "-";
  }
}
