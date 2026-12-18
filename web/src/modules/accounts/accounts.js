// ============================================================
// Module: Accounts, PIN Verification & Control Panel
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { t, applyLanguage, getLang, setLang } from "../../core/i18n.js";
import { apiUrl } from "../../core/api.js";
import {
  runtime,
  escapeHtml,
  getAccountsList,
  setAccountsList,
  getActiveAccountId,
  setActiveAccountId,
  getActiveAccount,
  saveAccounts,
  exportFullBackup,
  importFullBackup,
  getAllowedHosts,
  addAllowedHost,
  removeAllowedHost,
} from "../../core/state.js";
import { hashPinWithWasm } from "../../core/wasm.js";
import { openWindow } from "../../core/windowManager.js";
import { loadSysInfo, loadLiveMetrics, loadDiagnostics } from "../monitor/monitor.js";
import { loadListeningPorts, navigateInternalBrowser } from "../browser/browser.js";
import { syncAccountTermCwd } from "../terminal/terminal.js";
import { renderDesktopProjects } from "../projects/projects.js";
import { checkNginxAvailability } from "../nginx/nginx.js";
import { refreshUfw } from "../firewall/firewall.js";
import { refreshApps } from "../apps/apps.js";
import { scanDiskCleaner } from "../cleaner/cleaner.js";

let pendingSwitchAccount = null;

export function initAccountsModule() {
  const body = `
    <div class="cp-layout">
      <aside class="cp-sidebar">
        <button class="cp-nav-item active" data-cp="accounts" data-i18n="cpNavAccounts">👤 Hesaplar &amp; VPS</button>
        <button class="cp-nav-item" data-cp="appearance" data-i18n="cpNavAppearance">🌐 Dil &amp; Görünüm</button>
        <button class="cp-nav-item" data-cp="backup" data-i18n="cpNavBackup">💾 Yedekleme</button>
        <button class="cp-nav-item" data-cp="browserPerms" data-i18n="cpNavBrowserPerms">🌍 Tarayıcı İzinleri</button>
        <button class="cp-nav-item" data-cp="mcp" data-i18n="cpNavMcp">🤖 MCP &amp; AI</button>
        <button class="cp-nav-item" data-cp="tools" data-i18n="cpNavTools">🛠 Sistem Araçları</button>
      </aside>
      <div class="cp-content">
        <div id="cp-pane-accounts" class="mon-pane">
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
              <div id="acc-vps-fields" style="grid-column: span 2; display: none; grid-template-columns: 1.4fr 1fr 0.7fr 0.7fr; gap: 8px;">
                <div>
                  <label class="field-label" data-i18n="accHostLabel">VPS IP / Host</label>
                  <input id="acc-host" class="modal-input" type="text" placeholder="89.163.213.110" />
                </div>
                <div>
                  <label class="field-label" data-i18n="accSshUserLabel">SSH Kullanıcı</label>
                  <input id="acc-ssh-user" class="modal-input" type="text" placeholder="ubuntu" value="ubuntu" />
                </div>
                <div>
                  <label class="field-label" data-i18n="accSshPortLabel">SSH Port</label>
                  <input id="acc-ssh-port" class="modal-input" type="number" value="22" placeholder="22" />
                </div>
                <div>
                  <label class="field-label" data-i18n="accTunnelPortLabel">Tünel Portu</label>
                  <input id="acc-tunnel-port" class="modal-input" type="number" value="9091" placeholder="9091" />
                </div>
                <div style="grid-column: span 2;">
                  <label class="field-label" data-i18n="accSshPassLabel">SSH Şifre (otomatik kurulum için)</label>
                  <input id="acc-ssh-pass" class="modal-input" type="password" placeholder="••••••" />
                </div>
                <div style="grid-column: span 2;">
                  <label class="field-label" data-i18n="accSshKeyLabel">SSH Private Key (opsiyonel)</label>
                  <input id="acc-ssh-key" class="modal-input" type="text" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" />
                </div>
              </div>
            </div>
            <p id="acc-form-error" class="warning"></p>
            <p id="acc-form-status" class="subtitle-inline" style="margin:4px 0;min-height:14px;"></p>
            <div style="display:flex;gap:8px;margin-top:4px;flex-wrap:wrap;">
              <button id="btn-add-account" class="btn btn-primary btn-sm" data-i18n="addAccountBtn">Hesap Ekle</button>
              <button id="btn-deploy-account" class="btn btn-sm" style="display:none;" data-i18n="deployAccountBtn">🚀 Kur & Tüneli Başlat</button>
            </div>
          </div>
        </div>

        <div id="cp-pane-appearance" class="mon-pane" style="display:none;">
          <div class="monitor-card">
            <h4 data-i18n="cpLangTitle">Arayüz Dili</h4>
            <div style="display:flex;gap:8px;margin-top:6px;">
              <button id="cp-lang-tr" class="btn btn-sm">🇹🇷 Türkçe</button>
              <button id="cp-lang-en" class="btn btn-sm">🇺🇸 English</button>
            </div>
          </div>
          <div class="monitor-card">
            <h4 data-i18n="cpHudTitle">Masaüstü Sistem Durumu (HUD)</h4>
            <div style="display:flex;gap:8px;align-items:center;margin-top:6px;">
              <button id="cp-toggle-hud" class="btn btn-sm" data-i18n="cpToggleHudBtn">HUD Göster / Gizle</button>
              <button id="cp-fullscreen" class="btn btn-sm" data-i18n="fullscreen">⛶ Tam Ekran</button>
            </div>
          </div>
        </div>

        <div id="cp-pane-backup" class="mon-pane" style="display:none;">
          <div class="monitor-card">
            <h4 data-i18n="backupTitle">Yedekleme (Ayarlar, Hesaplar &amp; Projeler)</h4>
            <p class="subtitle" data-i18n="backupDesc">Hesaplarınız ve projeleriniz sunucuda otomatik senkronize edilir; ayrıca JSON olarak dışa/içe aktarabilirsiniz.</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px;">
              <button id="btn-export-backup" class="btn btn-primary btn-sm" data-i18n="exportBtn">⬇ Dışa Aktar (JSON)</button>
              <button id="btn-import-backup" class="btn btn-sm" data-i18n="importBtn">⬆ İçe Aktar (JSON)</button>
              <input id="backup-file-input" type="file" accept=".json" style="display:none;" />
              <span id="backup-status" class="subtitle-inline"></span>
            </div>
          </div>
        </div>

        <div id="cp-pane-browserPerms" class="mon-pane" style="display:none;">
          <div class="monitor-card">
            <h4 data-i18n="cpBrowserPermsTitle">İzin Verilen Dış Siteler</h4>
            <p class="subtitle" data-i18n="cpBrowserPermsDesc">İç tarayıcının erişebileceği dış domainleri ekleyin (örn: elektriklen.com, *.github.com).</p>
            <div style="display:flex;gap:8px;margin-top:8px;">
              <input id="cp-allow-host" class="modal-input" type="text" placeholder="elektriklen.com" style="flex:1;" />
              <button id="btn-cp-allow-add" class="btn btn-primary btn-sm" data-i18n="cpAllowAddBtn">+ İzin Ver</button>
            </div>
            <div id="cp-allowed-list" class="acc-list" style="margin-top:10px;"></div>
          </div>
        </div>

        <div id="cp-pane-mcp" class="mon-pane" style="display:none;">
          <div class="monitor-card">
            <h4 data-i18n="cpMcpTitle">MCP Sunucusu (AI Agent Entegrasyonu)</h4>
            <div style="display:flex;gap:8px;align-items:center;margin:6px 0;">
              <code id="cp-mcp-url">/mcp</code>
              <button id="cp-copy-mcp" class="btn btn-primary btn-sm" data-i18n="copyMcpBtn">🤖 MCP Config Kopyala (/mcp)</button>
            </div>
            <div id="cp-mcp-tools" class="diag-ports" style="margin-top:8px;"></div>
          </div>
        </div>

        <div id="cp-pane-tools" class="mon-pane" style="display:none;">
          <div class="monitor-card">
            <h4 data-i18n="cpNavTools">Sistem Araçları</h4>
            <div class="cp-tools-grid">
              <button class="btn btn-sm cp-open-win" data-win="win-monitor">📊 <span data-i18n="monitorTitle">Sistem Monitörü</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-ufw">🛡 <span data-i18n="ufwTitle">Güvenlik Duvarı (UFW)</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-nginx">🌐 <span data-i18n="nginxTitle">Nginx Yönetimi</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-apps">📦 <span data-i18n="appsTitle">Apps &amp; Paketler</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-cleaner">🧹 <span data-i18n="cleanerTitle">Disk Temizleyici</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-logs">📜 <span data-i18n="logsTitle">Log İzleyici</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-terminal">>_ <span data-i18n="terminalTitle">Terminal</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-browser">🌍 <span data-i18n="browserTitle">Tarayıcı</span></button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-accounts",
    title: "Denetim Masası",
    titleI18n: "controlPanelTitle",
    geometry: { top: 70, left: 200, width: 680, height: 480 },
    body,
    onOpen: () => loadMcpToolsIntoCp(),
  });

  document.querySelectorAll(".cp-nav-item").forEach((btn) => {
    btn.onclick = () => switchCpSection(btn.dataset.cp);
  });
  document.getElementById("cp-lang-tr").onclick = () => setLang("tr");
  document.getElementById("cp-lang-en").onclick = () => setLang("en");
  document.getElementById("cp-toggle-hud").onclick = () => {
    const hud = document.getElementById("desktop-hud");
    if (hud) hud.style.display = hud.style.display === "none" ? "flex" : "none";
  };
  document.getElementById("cp-fullscreen").onclick = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  };
  document.getElementById("cp-copy-mcp").onclick = async () => {
    const cfg = JSON.stringify({ mcpServers: { wasmos: { url: apiUrl("/mcp").startsWith("http") ? apiUrl("/mcp") : `${window.location.origin}/mcp` } } }, null, 2);
    try { await navigator.clipboard.writeText(cfg); } catch {}
    const btn = document.getElementById("cp-copy-mcp");
    btn.textContent = t("mcpCopied");
    setTimeout(() => { btn.textContent = t("copyMcpBtn"); }, 1800);
  };
  document.querySelectorAll(".cp-open-win").forEach((btn) => {
    btn.onclick = () => openWindow(btn.dataset.win);
  });

  document.getElementById("btn-cp-allow-add").onclick = async () => {
    const inp = document.getElementById("cp-allow-host");
    if (!inp.value.trim()) return;
    await addAllowedHost(inp.value);
    inp.value = "";
    renderAllowedHostsUI();
  };
  document.getElementById("cp-allow-host").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("btn-cp-allow-add").click();
  });
  renderAllowedHostsUI();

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
    const isRemote = e.target.value === "remote";
    document.getElementById("acc-vps-fields").style.display = isRemote ? "grid" : "none";
    document.getElementById("btn-deploy-account").style.display = isRemote ? "inline-flex" : "none";
  };

  document.getElementById("btn-deploy-account").onclick = async () => {
    const name = document.getElementById("acc-name").value.trim();
    const pin = document.getElementById("acc-pin").value.trim();
    const host = document.getElementById("acc-host").value.trim();
    const sshUser = document.getElementById("acc-ssh-user").value.trim() || "ubuntu";
    const sshPort = Number(document.getElementById("acc-ssh-port").value) || 22;
    const tunnelPort = Number(document.getElementById("acc-tunnel-port").value) || 9091;
    const password = document.getElementById("acc-ssh-pass").value;
    const privateKey = document.getElementById("acc-ssh-key").value.trim();
    const errEl = document.getElementById("acc-form-error");
    const stEl = document.getElementById("acc-form-status");
    if (!name || !host || (!password && !privateKey)) {
      errEl.textContent = t("deployMissingErr");
      return;
    }
    errEl.textContent = "";
    stEl.textContent = t("deployingMsg");
    stEl.style.color = "#8b949e";
    const deployBtn = document.getElementById("btn-deploy-account");
    if (deployBtn) deployBtn.disabled = true;
    try {
      const res = await fetch("/api/vps/deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host, sshPort, sshUser, password, privateKey, tunnelPort }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.error || "Deploy failed";
        stEl.textContent = "";
        return;
      }
      const list = getAccountsList();
      const existing = list.find((a) => a.type === "remote" && Number(a.tunnelPort) === tunnelPort);
      if (existing) {
        Object.assign(existing, {
          name,
          vpsHost: host,
          sshUser,
          sshPort,
          tunnelPort,
          endpoint: `http://localhost:${tunnelPort}`,
          pinHash: pin ? hashPinWithWasm(pin) : existing.pinHash,
        });
      } else {
        list.push({
          id: `acc-${Date.now()}`,
          name,
          type: "remote",
          vpsHost: host,
          sshUser,
          sshPort,
          tunnelPort,
          endpoint: `http://localhost:${tunnelPort}`,
          pinHash: pin ? hashPinWithWasm(pin) : "",
        });
      }
      saveAccounts();
      document.getElementById("acc-name").value = "";
      document.getElementById("acc-host").value = "";
      document.getElementById("acc-ssh-pass").value = "";
      document.getElementById("acc-ssh-key").value = "";
      document.getElementById("acc-pin").value = "";
      stEl.textContent = `✓ ${data.remoteDir} (${data.endpoint})`;
      stEl.style.color = "#3fb950";
      renderAccountUI();
    } catch (err) {
      errEl.textContent = err.message || String(err);
      stEl.textContent = "";
    } finally {
      if (deployBtn) deployBtn.disabled = false;
    }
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

  document.getElementById("btn-export-backup").onclick = () => {
    const json = exportFullBackup();
    const blob = new Blob([json], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `wasmos-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    const st = document.getElementById("backup-status");
    st.textContent = `✓ ${t("exportDone")}`;
    st.style.color = "#3fb950";
  };

  document.getElementById("btn-import-backup").onclick = () => {
    document.getElementById("backup-file-input").click();
  };

  document.getElementById("backup-file-input").onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const st = document.getElementById("backup-status");
    try {
      const text = await file.text();
      importFullBackup(text);
      renderAccountUI();
      renderDesktopProjects();
      applyLanguage();
      await loadSysInfo();
      st.textContent = `✓ ${t("importDone")}`;
      st.style.color = "#3fb950";
    } catch (err) {
      st.textContent = `✗ ${err.message}`;
      st.style.color = "#f85149";
    }
    e.target.value = "";
  };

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

export function switchCpSection(section) {
  document.querySelectorAll(".cp-nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.cp === section);
  });
  ["accounts", "appearance", "backup", "browserPerms", "mcp", "tools"].forEach((s) => {
    const el = document.getElementById(`cp-pane-${s}`);
    if (el) el.style.display = s === section ? "flex" : "none";
  });
  if (section === "browserPerms") renderAllowedHostsUI();
  if (section === "mcp") loadMcpToolsIntoCp();
}

function renderAllowedHostsUI() {
  const listEl = document.getElementById("cp-allowed-list");
  if (!listEl) return;
  const hosts = getAllowedHosts();
  listEl.innerHTML = "";
  if (hosts.length === 0) {
    listEl.innerHTML = `<div class="empty">${t("cpNoAllowedHosts")}</div>`;
    return;
  }
  for (const host of hosts) {
    const row = document.createElement("div");
    row.className = "acc-row";
    row.innerHTML = `
      <div><code>${escapeHtml(host)}</code></div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-sm cp-open-host">🌐</button>
        <button class="btn btn-sm btn-danger cp-del-host">${t("deleteBtn")}</button>
      </div>
    `;
    row.querySelector(".cp-open-host").onclick = () => {
      openWindow("win-browser");
      navigateInternalBrowser(host.replace(/^\*\./, ""));
    };
    row.querySelector(".cp-del-host").onclick = async () => {
      await removeAllowedHost(host);
      renderAllowedHostsUI();
    };
    listEl.appendChild(row);
  }
}

async function loadMcpToolsIntoCp() {
  const urlEl = document.getElementById("cp-mcp-url");
  const listEl = document.getElementById("cp-mcp-tools");
  if (!listEl) return;
  const endpoint = apiUrl("/mcp");
  if (urlEl) urlEl.textContent = endpoint.startsWith("http") ? endpoint : `${window.location.origin}/mcp`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const data = await res.json();
    const tools = data.result?.tools || [];
    listEl.innerHTML = "";
    for (const tool of tools) {
      const badge = document.createElement("span");
      badge.className = "port-badge loc";
      badge.title = tool.description || "";
      badge.textContent = tool.name;
      listEl.appendChild(badge);
    }
  } catch {
    listEl.textContent = "Offline";
  }
}
