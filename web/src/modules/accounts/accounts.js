// ============================================================
// Module: Accounts, PIN Verification & Control Panel
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { t } from "../../core/i18n.js";
import {
  runtime,
  escapeHtml,
  getAccountsList,
  setAccountsList,
  getActiveAccountId,
  setActiveAccountId,
  getActiveAccount,
  saveAccounts,
} from "../../core/state.js";
import { hashPinWithWasm } from "../../core/wasm.js";
import { openWindow } from "../../core/windowManager.js";
import { loadSysInfo, loadLiveMetrics, loadDiagnostics } from "../monitor/monitor.js";
import { loadListeningPorts } from "../browser/browser.js";
import { syncAccountTermCwd } from "../terminal/terminal.js";
import { renderDesktopProjects } from "../projects/projects.js";
import { checkNginxAvailability } from "../nginx/nginx.js";
import { refreshUfw } from "../firewall/firewall.js";
import { refreshApps } from "../apps/apps.js";
import { scanDiskCleaner } from "../cleaner/cleaner.js";

let pendingSwitchAccount = null;

export function initAccountsModule() {
  const body = `
    <div class="monitor-body">
      <div class="monitor-card">
        <h4 data-i18n="savedAccountsTitle">Kayıtlı Hesaplar</h4>
        <div id="accounts-list" class="acc-list"></div>
      </div>
      <div class="monitor-card">
        <h4 data-i18n="addAccountTitle">+ Yeni Hesap Ekle</h4>
        <div class="acc-form-grid">
          <div>
            <label class="field-label" data-i18n="accNameLabel">Hesap Adı</label>
            <input id="acc-name" class="modal-input" type="text" placeholder="VPS Prod" />
          </div>
          <div>
            <label class="field-label" data-i18n="accTypeLabel">Tür</label>
            <select id="acc-type" class="modal-input">
              <option value="local">Local</option>
              <option value="remote">Remote VPS</option>
            </select>
          </div>
          <div>
            <label class="field-label" data-i18n="accPinLabel">PIN (4-6 hane, opsiyonel)</label>
            <input id="acc-pin" class="modal-input" type="password" inputmode="numeric" maxlength="8" placeholder="••••" />
          </div>
          <div id="acc-vps-fields" style="grid-column: span 2; display: none; grid-template-columns: 1.4fr 1fr 0.8fr; gap: 8px;">
            <div>
              <label class="field-label" data-i18n="accHostLabel">VPS IP / Host</label>
              <input id="acc-host" class="modal-input" type="text" placeholder="89.163.213.110" />
            </div>
            <div>
              <label class="field-label" data-i18n="accSshUserLabel">SSH Kullanıcı</label>
              <input id="acc-ssh-user" class="modal-input" type="text" placeholder="ubuntu" value="ubuntu" />
            </div>
            <div>
              <label class="field-label" data-i18n="accTunnelPortLabel">Tünel Portu</label>
              <input id="acc-tunnel-port" class="modal-input" type="number" value="9090" placeholder="9090" />
            </div>
          </div>
        </div>
        <p id="acc-form-error" class="warning"></p>
        <button id="btn-add-account" class="btn btn-primary btn-sm" style="margin-top:4px;" data-i18n="addAccountBtn">Hesap Ekle</button>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-accounts",
    title: "Denetim Masası — Hesaplar",
    titleI18n: "accountsWinTitle",
    geometry: { top: 86, left: 240, width: 540, height: 460 },
    body,
  });

  document.getElementById("btn-account").onclick = (e) => {
    e.stopPropagation();
    const pop = document.getElementById("account-popover");
    const show = pop.style.display === "none";
    document.getElementById("control-center").style.display = "none";
    renderAccountUI();
    pop.style.display = show ? "flex" : "none";
  };

  document.addEventListener("click", (e) => {
    const pop = document.getElementById("account-popover");
    if (pop.style.display !== "none" && !e.target.closest("#account-popover") && !e.target.closest("#btn-account")) {
      pop.style.display = "none";
    }
  });

  document.getElementById("cc-open-accounts").onclick = () => {
    document.getElementById("control-center").style.display = "none";
    renderAccountUI();
    openWindow("win-accounts");
  };
  document.getElementById("pop-manage-accounts").onclick = () => {
    document.getElementById("account-popover").style.display = "none";
    renderAccountUI();
    openWindow("win-accounts");
  };

  document.getElementById("acc-type").onchange = (e) => {
    document.getElementById("acc-vps-fields").style.display = e.target.value === "remote" ? "grid" : "none";
  };

  document.getElementById("btn-add-account").onclick = () => {
    const name = document.getElementById("acc-name").value.trim();
    const type = document.getElementById("acc-type").value;
    const pin = document.getElementById("acc-pin").value.trim();
    const vpsHost = document.getElementById("acc-host").value.trim();
    const sshUser = document.getElementById("acc-ssh-user").value.trim() || "ubuntu";
    const tunnelPort = Number(document.getElementById("acc-tunnel-port").value) || 9090;
    const errEl = document.getElementById("acc-form-error");
    if (!name || (type === "remote" && !vpsHost)) {
      errEl.textContent = t("enterNameErr");
      return;
    }
    errEl.textContent = "";
    const list = getAccountsList();
    list.push({
      id: `acc-${Date.now()}`,
      name,
      type,
      vpsHost: type === "remote" ? vpsHost : "",
      sshUser: type === "remote" ? sshUser : "",
      tunnelPort: type === "remote" ? tunnelPort : 8080,
      endpoint: type === "remote" ? `http://localhost:${tunnelPort}` : "",
      pinHash: pin ? hashPinWithWasm(pin) : "",
    });
    saveAccounts();
    document.getElementById("acc-name").value = "";
    document.getElementById("acc-host").value = "";
    document.getElementById("acc-pin").value = "";
    renderAccountUI();
  };

  document.getElementById("pin-cancel").onclick = () => {
    pendingSwitchAccount = null;
    document.getElementById("pin-modal").style.display = "none";
  };

  const submitPinVerify = () => {
    if (!pendingSwitchAccount) return;
    const pin = document.getElementById("pin-verify-input").value.trim();
    if (hashPinWithWasm(pin) !== pendingSwitchAccount.pinHash) {
      document.getElementById("pin-error").textContent = t("wrongPinErr");
      return;
    }
    const target = pendingSwitchAccount;
    pendingSwitchAccount = null;
    document.getElementById("pin-modal").style.display = "none";
    applyAccountSwitch(target);
  };

  document.getElementById("pin-submit").onclick = submitPinVerify;
  document.getElementById("pin-verify-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitPinVerify();
  });

  renderAccountUI();
}

export function renderAccountUI() {
  const accountsList = getAccountsList();
  const active = getActiveAccount();
  const switcher = document.getElementById("account-switcher-list");
  const list = document.getElementById("accounts-list");
  if (!switcher || !list) return;

  switcher.innerHTML = "";
  list.innerHTML = "";

  for (const acc of accountsList) {
    const isCur = acc.id === active.id;
    const swBtn = document.createElement("button");
    swBtn.className = `acc-switch-item ${isCur ? "current" : ""}`;
    swBtn.innerHTML = `<span>${isCur ? "●" : "○"} ${escapeHtml(acc.name)}</span><span>${acc.pinHash ? "🔒 " : ""}${acc.type}</span>`;
    swBtn.onclick = () => {
      document.getElementById("account-popover").style.display = "none";
      if (!isCur) requestSwitchAccount(acc);
    };
    switcher.appendChild(swBtn);

    const row = document.createElement("div");
    row.className = "acc-row";
    const metaText =
      acc.type === "remote" && acc.vpsHost
        ? `${escapeHtml(acc.sshUser || "ubuntu")}@${escapeHtml(acc.vpsHost)} • :${acc.tunnelPort || 9090}`
        : `${acc.type} • ${escapeHtml(acc.endpoint || window.location.origin)}`;
    const sshCmd =
      acc.type === "remote" && acc.vpsHost
        ? `ssh -N -L ${acc.tunnelPort || 9090}:127.0.0.1:18080 ${acc.sshUser || "ubuntu"}@${acc.vpsHost}`
        : "";
    row.innerHTML = `
      <div>
        <div><strong>${escapeHtml(acc.name)}</strong> ${acc.pinHash ? "🔒" : ""}</div>
        <div class="acc-row-meta">${metaText}</div>
      </div>
      <div style="display:flex;gap:6px;">
        ${sshCmd ? `<button class="btn btn-sm acc-ssh-copy" title="${escapeHtml(sshCmd)}">SSH</button>` : ""}
        ${isCur ? `<span class="perm-badge" style="color:#3fb950;">${t("activeTag")}</span>` : `<button class="btn btn-sm acc-sw-btn">${t("switchBtn")}</button>`}
        ${accountsList.length > 1 ? `<button class="btn btn-sm btn-danger acc-del-btn">${t("deleteBtn")}</button>` : ""}
      </div>
    `;
    row.querySelector(".acc-ssh-copy")?.addEventListener("click", async (e) => {
      try { await navigator.clipboard.writeText(sshCmd); } catch {}
      e.target.textContent = "✓";
      setTimeout(() => { e.target.textContent = "SSH"; }, 1400);
    });
    row.querySelector(".acc-sw-btn")?.addEventListener("click", () => requestSwitchAccount(acc));
    row.querySelector(".acc-del-btn")?.addEventListener("click", () => {
      const next = getAccountsList().filter((a) => a.id !== acc.id);
      setAccountsList(next);
      if (getActiveAccountId() === acc.id) setActiveAccountId(next[0].id);
      saveAccounts();
      renderAccountUI();
    });
    list.appendChild(row);
  }
}

function requestSwitchAccount(acc) {
  if (acc.pinHash) {
    pendingSwitchAccount = acc;
    document.getElementById("pin-account-name").textContent = acc.name;
    const pinInput = document.getElementById("pin-verify-input");
    pinInput.value = "";
    document.getElementById("pin-error").textContent = "";
    document.getElementById("pin-modal").style.display = "flex";
    setTimeout(() => pinInput.focus(), 20);
    return;
  }
  applyAccountSwitch(acc);
}

async function applyAccountSwitch(acc) {
  setActiveAccountId(acc.id);
  saveAccounts();
  renderAccountUI();
  const topUser = document.getElementById("topbar-user");
  if (topUser) topUser.textContent = `${acc.name} (...)`;
  const online = await loadSysInfo();
  if (!online && acc.type === "remote") {
    const sshCmd = `ssh -N -L ${acc.tunnelPort || 9090}:127.0.0.1:18080 ${acc.sshUser || "ubuntu"}@${acc.vpsHost || ""}`;
    alert(`"${acc.name}" bağlantısı kurulamadı (localhost:${acc.tunnelPort || 9090}).\n\nSSH tünelini açın:\n${sshCmd}`);
  }
  await loadLiveMetrics();
  await loadListeningPorts();
  syncAccountTermCwd();
  renderDesktopProjects();
  checkNginxAvailability();
  if (document.getElementById("win-ufw")?.style.display !== "none") refreshUfw();
  if (document.getElementById("win-apps")?.style.display !== "none") refreshApps();
  if (document.getElementById("win-cleaner")?.style.display !== "none") scanDiskCleaner();
  runtime.fileManagers.forEach((fm) => fm.refresh());
  if (document.getElementById("win-monitor").style.display !== "none") {
    loadDiagnostics();
  }
}
