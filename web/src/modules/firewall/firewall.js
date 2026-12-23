// ============================================================
// Module: UFW Firewall Manager & Logs
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiJson } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { escapeHtml, maskIPsInText } from "../../core/state.js";

let currentUfwTab = "rules";
let ufwLogsRaw = [];
let ufwActive = false;

export function initFirewallModule() {
  const toolbar = createToolbar({
    groups: [
      {
        id: "ufw-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Kurallar", i18n: "ufwTabRules", dataset: { ufwtab: "rules" } },
          { type: "button", className: "tab", text: "UFW Logları", i18n: "ufwTabLogs", dataset: { ufwtab: "logs" } },
        ],
      },
      {
        items: [
          { type: "span", id: "ufw-status-pill", className: "perm-badge", text: "-" },
          { type: "button", id: "btn-ufw-toggle", className: "btn btn-sm", text: "Etkinleştir", onClick: toggleUfw },
          { type: "button", id: "btn-ufw-refresh", className: "btn btn-sm", text: "↻", onClick: refreshUfw },
        ],
      },
    ],
  });

  const body = `
    <div class="monitor-body">
      <div id="ufw-pane-rules" class="mon-pane">
        <div id="ufw-not-installed" class="monitor-card" style="display:none;">
          <div class="subtitle" data-i18n="ufwNotInstalled">Bu sistemde UFW kurulu değil (Ubuntu VPS'e bağlandığınızda kurallar burada görünür).</div>
        </div>
        <div id="ufw-rule-form" class="monitor-card">
          <h4 data-i18n="ufwAddRuleTitle">+ Yeni Kural Ekle</h4>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <select id="ufw-action" class="modal-input" style="width:95px;">
              <option value="allow">ALLOW</option>
              <option value="deny">DENY</option>
              <option value="limit">LIMIT</option>
            </select>
            <input id="ufw-target" class="modal-input" type="text" placeholder="80/tcp, 3000..." style="flex:1;min-width:130px;" />
            <input id="ufw-from" class="modal-input" type="text" placeholder="Kaynak IP (opsiyonel)" style="flex:1;min-width:130px;" />
            <button id="btn-ufw-add" class="btn btn-primary btn-sm" data-i18n="ufwAddBtn">Kural Ekle</button>
          </div>
          <p id="ufw-error" class="warning"></p>
        </div>
        <div class="monitor-card" style="flex:1;min-height:0;display:flex;flex-direction:column;">
          <h4 data-i18n="ufwRulesListTitle">Aktif Kurallar</h4>
          <div id="ufw-rules-list" style="overflow:auto;display:flex;flex-direction:column;gap:4px;"><div class="empty" data-i18n="loading">Yükleniyor...</div></div>
        </div>
      </div>

      <div id="ufw-pane-logs" class="mon-pane" style="display:none;flex:1;min-height:0;">
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="ufw-log-filter" class="fm-filter" type="text" style="flex:1;" placeholder="BLOCK, ALLOW, IP, port ara..." />
          <span id="ufw-log-src" class="subtitle-inline">-</span>
        </div>
        <div id="ufw-log-output" class="log-output" style="flex:1;min-height:200px;"></div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-ufw",
    title: "Güvenlik Duvarı (UFW)",
    titleI18n: "ufwTitle",
    geometry: { top: 70, left: 190, width: 650, height: 470 },
    toolbar,
    body,
    onOpen: () => refreshUfw(),
  });

  document.querySelectorAll("[data-ufwtab]").forEach((btn) => {
    btn.onclick = () => {
      currentUfwTab = btn.dataset.ufwtab;
      document.querySelectorAll("[data-ufwtab]").forEach((b) => b.classList.toggle("active", b.dataset.ufwtab === currentUfwTab));
      document.getElementById("ufw-pane-rules").style.display = currentUfwTab === "rules" ? "flex" : "none";
      document.getElementById("ufw-pane-logs").style.display = currentUfwTab === "logs" ? "flex" : "none";
      if (currentUfwTab === "logs") loadUfwLogs();
    };
  });

  document.getElementById("btn-ufw-add").onclick = addUfwRule;
  document.getElementById("ufw-log-filter").oninput = renderUfwLogs;
}

export async function refreshUfw() {
  if (currentUfwTab === "logs") await loadUfwLogs();
  const pill = document.getElementById("ufw-status-pill");
  const toggleBtn = document.getElementById("btn-ufw-toggle");
  const notInst = document.getElementById("ufw-not-installed");
  const form = document.getElementById("ufw-rule-form");
  const list = document.getElementById("ufw-rules-list");

  const { ok, data } = await apiJson("/api/ufw/status");
  if (!ok || !data.installed) {
    if (pill) {
      pill.textContent = "N/A";
      pill.style.color = "#8b949e";
    }
    if (notInst) notInst.style.display = "block";
    if (form) form.style.display = "none";
    if (toggleBtn) toggleBtn.style.display = "none";
    if (list) list.innerHTML = "";
    return;
  }

  notInst.style.display = "none";
  form.style.display = "block";
  toggleBtn.style.display = "inline-flex";
  ufwActive = Boolean(data.active);
  pill.textContent = ufwActive ? "ACTIVE" : "INACTIVE";
  pill.style.color = ufwActive ? "#3fb950" : "#f85149";
  toggleBtn.textContent = ufwActive ? t("ufwDisableBtn") : t("ufwEnableBtn");

  list.innerHTML = "";
  const rules = data.rules || [];
  if (rules.length === 0) {
    list.innerHTML = `<div class="empty">${t("ufwNoRules")}</div>`;
    return;
  }

  for (const r of rules) {
    const row = document.createElement("div");
    row.className = "acc-row";
    row.innerHTML = `
      <div><code>[${r.num}]</code> <span>${escapeHtml(r.rule)}</span></div>
      <button class="btn btn-sm btn-danger">${t("deleteBtn")}</button>
    `;
    row.querySelector("button").onclick = async () => {
      if (/\b22\b|ssh/i.test(r.rule) && !confirm(t("ufwSshWarn"))) return;
      await apiJson("/api/ufw/delete", { num: r.num });
      refreshUfw();
    };
    list.appendChild(row);
  }
}

async function addUfwRule() {
  const errEl = document.getElementById("ufw-error");
  errEl.textContent = "";
  const action = document.getElementById("ufw-action").value;
  const target = document.getElementById("ufw-target").value.trim();
  const from = document.getElementById("ufw-from").value.trim();
  if (!target) {
    errEl.textContent = t("enterNameErr");
    return;
  }
  const { ok, data } = await apiJson("/api/ufw/rule", { action, target, from });
  if (!ok) {
    errEl.textContent = data.error || "Error";
    return;
  }
  document.getElementById("ufw-target").value = "";
  document.getElementById("ufw-from").value = "";
  refreshUfw();
}

async function toggleUfw() {
  if (ufwActive && !confirm(t("ufwDisableWarn"))) return;
  await apiJson("/api/ufw/toggle", { enable: !ufwActive });
  refreshUfw();
}

async function loadUfwLogs() {
  const { data } = await apiJson("/api/ufw/logs");
  document.getElementById("ufw-log-src").textContent = data.source || "-";
  ufwLogsRaw = data.lines || [];
  renderUfwLogs();
}

function renderUfwLogs() {
  const out = document.getElementById("ufw-log-output");
  const q = document.getElementById("ufw-log-filter").value.trim().toLowerCase();
  out.innerHTML = "";
  const filtered = ufwLogsRaw.filter((l) => l && (!q || l.toLowerCase().includes(q)));
  if (filtered.length === 0) {
    out.innerHTML = `<div class="empty">Log satırı yok.</div>`;
    return;
  }
  for (const line of filtered) {
    const div = document.createElement("div");
    let cls = "log-line";
    if (line.includes("BLOCK") || line.includes("DENY")) cls += " log-err";
    else if (line.includes("ALLOW")) cls += " log-warn";
    div.className = cls;
    div.textContent = maskIPsInText(line);
    out.appendChild(div);
  }
  out.scrollTop = out.scrollHeight;
}
