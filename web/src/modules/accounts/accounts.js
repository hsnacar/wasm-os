// ============================================================
// Module: Accounts, PIN Verification & Control Panel
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { t, applyLanguage, getLang, setLang } from "../../core/i18n.js";
import { apiUrl, apiJson, apiHeaders } from "../../core/api.js";
import { showNotification } from "../../core/notify.js";
import { bindStrictIntInput, bindLinuxNameInput, bindHostInput, validateLinuxName } from "../../core/validate.js";
import {
  runtime,
  escapeHtml,
  maskIP,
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
  loadServerStorageState,
  switchServerStorageMode,
  getActiveStorageMode,
  getActiveLinuxUser,
  setActiveLinuxUser,
  getIsSuperUser,
  setIsSuperUser,
  setTheme,
} from "../../core/state.js";
import { hashPinWithWasm } from "../../core/wasm.js";
import { openWindow, closeWindow } from "../../core/windowManager.js";
import { loadSysInfo, loadLiveMetrics, loadDiagnostics } from "../monitor/monitor.js";
import { loadListeningPorts, navigateInternalBrowser } from "../browser/browser.js";

let editingAccountId = null;
import { syncAccountTermCwd } from "../terminal/terminal.js";
import { renderDesktopProjects } from "../projects/projects.js";
import { checkNginxAvailability } from "../nginx/nginx.js";
import { checkFail2banAvailability } from "../fail2ban/fail2ban.js";
import { checkMailAvailability } from "../mail/mail.js";
import { checkK8sAvailability } from "../k8s/k8s.js";
import { checkApacheAvailability } from "../apache/apache.js";
import { refreshUfw } from "../firewall/firewall.js";
import { refreshApps } from "../apps/apps.js";
import { scanDiskCleaner } from "../cleaner/cleaner.js";
import { reloadDbConnectionsFromStorage } from "../database/database.js";
import { loadAIHistory, refreshAIStatusBanner } from "../ai/ai.js";

let pendingSwitchAccount = null;
let pendingDeployAccount = null;
let pendingDeleteAccount = null;
let cachedLinuxUsers = [];
const accountWindowMemory = new Map(); // `${connId}:${linuxUser}` -> string[] open window IDs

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
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <h4 style="margin:0;" data-i18n="cpLinuxUsersTitle">Sunucudaki Linux Kullanıcıları</h4>
              <button id="btn-toggle-new-linux-user" class="btn btn-sm" type="button" style="display:none;" title="Yeni Linux Kullanıcısı">+</button>
            </div>
            <p class="subtitle" data-i18n="cpLinuxUsersDesc">Bağlı olduğunuz sunucudaki gerçek Linux kullanıcı hesapları. Yeni kullanıcı oluşturma yalnızca superuser (root/sudo) yetkisiyle yapılabilir.</p>
            <div id="linux-users-list" class="acc-list" style="margin-top:8px;"></div>
          </div>
          <div id="cp-no-superuser-msg" class="monitor-card" style="display:none;">
            <p class="subtitle" style="margin:0;" data-i18n="cpNoSuperUserNotice">🔒 Yeni kullanıcı oluşturmak veya silmek için bu sunucuda superuser (root/sudo) yetkisi gereklidir.</p>
          </div>
          <div id="cp-linux-user-form" class="monitor-card" style="display:none;">
            <h4 data-i18n="cpNewLinuxUserTitle">+ Yeni Linux Kullanıcısı Oluştur</h4>
            <div class="acc-form-grid">
              <div>
                <label class="field-label" data-i18n="cpLinuxUsernameLabel">Kullanıcı Adı</label>
                <input id="lu-username" class="modal-input" type="text" placeholder="kampara" />
              </div>
              <div>
                <label class="field-label" data-i18n="cpLinuxPassLabel">Şifre</label>
                <input id="lu-password" class="modal-input" type="password" placeholder="••••••" />
              </div>
              <div style="grid-column: span 2;">
                <label class="field-label" data-i18n="cpLinuxHomeLabel">Home Klasörü (opsiyonel)</label>
                <input id="lu-home" class="modal-input" type="text" placeholder="/home/kampara" />
              </div>
              <div style="grid-column: span 2;">
                <label class="field-label" data-i18n="cpLinuxThemeLabel">Kullanıcı Teması</label>
                <select id="lu-theme" class="modal-input">
                  <option value="default" data-i18n="cpThemeDefaultBtn">🌑 Varsayılan (Koyu Cam)</option>
                  <option value="mono" data-i18n="cpThemeMonoBtn">⬛ Siyah-Beyaz (Monokrom)</option>
                </select>
              </div>
              <div style="grid-column: span 2; display:flex; align-items:center; gap:8px;">
                <input id="lu-sudo" type="checkbox" />
                <label for="lu-sudo" style="font-size:12px;" data-i18n="cpLinuxSudoLabel">sudo yetkisi ver</label>
              </div>
            </div>
            <p id="lu-form-error" class="warning"></p>
            <p id="lu-form-status" class="subtitle-inline" style="min-height:14px;"></p>
            <button id="btn-create-linux-user" class="btn btn-primary btn-sm" style="margin-top:4px;" data-i18n="cpCreateLinuxUserBtn">Kullanıcı Oluştur</button>
          </div>
          <div id="cp-linux-groups-card" class="monitor-card" style="margin-top:10px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <h4 style="margin:0;">👥 Linux Grupları &amp; Paylaşımlı Proje Klasörleri</h4>
              <button id="btn-toggle-new-linux-group" class="btn btn-sm" type="button" style="display:none;" title="Yeni Grup">+</button>
            </div>
            <p class="subtitle">Aynı gruptaki kullanıcılar ortak proje klasörüne (<code>chmod 2770</code>) erişebilir; grup dışındaki kullanıcılar göremez.</p>
            <div id="linux-groups-list" class="acc-list" style="margin-top:8px;"></div>
            <div id="cp-linux-group-form" style="display:none;margin-top:10px;border-top:1px solid var(--border);padding-top:10px;">
              <div class="acc-form-grid">
                <div>
                  <label class="field-label">Grup Adı</label>
                  <input id="lg-name" class="modal-input" type="text" placeholder="elektriklen-dev" />
                </div>
                <div>
                  <label class="field-label">Paylaşımlı Klasör (opsiyonel)</label>
                  <input id="lg-dir" class="modal-input" type="text" placeholder="/srv/groups/elektriklen-dev" />
                </div>
              </div>
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin:6px 0;cursor:pointer;">
                <input id="lg-create-dir" type="checkbox" checked />
                <span>Paylaşımlı grup klasörü oluştur (<code>setgid 2770</code>)</span>
              </label>
              <button id="btn-create-linux-group" class="btn btn-primary btn-sm" type="button">+ Grup Oluştur</button>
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
            <h4 data-i18n="cpThemeTitle">Görünüm Teması</h4>
            <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;">
              <button id="cp-theme-default" class="btn btn-sm" data-i18n="cpThemeDefaultBtn">🌑 Varsayılan (Koyu Cam)</button>
              <button id="cp-theme-mono" class="btn btn-sm" data-i18n="cpThemeMonoBtn">⬛ Siyah-Beyaz (Monokrom)</button>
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
            <h4 data-i18n="cpStorageTitle">Sunucu Depolama Modu (İzole)</h4>
            <p class="subtitle" data-i18n="cpStorageDesc">Bu sunucunun proje kısayolları, veritabanı profilleri ve tarayıcı izinlerini tarayıcı yerine doğrudan sunucudaki SQLite veritabanında (wasmos.db) saklayabilirsiniz.</p>
            <div id="cp-storage-info" class="subtitle-inline" style="margin:6px 0;">-</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <button id="btn-storage-sqlite" class="btn btn-primary btn-sm" data-i18n="cpStorageSqliteBtn">💾 SQLite'a Geç (Bu Sunucu)</button>
              <button id="btn-storage-local" class="btn btn-sm" data-i18n="cpStorageLocalBtn">Tarayıcı (LocalStorage)</button>
            </div>
          </div>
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
            <p class="subtitle" data-i18n="cpBrowserPermsDesc">İç tarayıcının erişebileceği dış domainleri ekleyin (örn: example.com, *.github.com).</p>
            <div style="display:flex;gap:8px;margin-top:8px;">
              <input id="cp-allow-host" class="modal-input" type="text" placeholder="example.com, *.google.com veya *" style="flex:1;" />
              <button id="btn-cp-allow-add" class="btn btn-primary btn-sm" data-i18n="cpAllowAddBtn">+ İzin Ver</button>
            </div>
            <div id="cp-allowed-list" class="acc-list" style="margin-top:10px;"></div>
          </div>
        </div>

        <div id="cp-pane-mcp" class="mon-pane" style="display:none;">
          <div class="monitor-card">
            <h4 style="margin-top:0;">✨ Yapay Zeka API Ayarları (NVIDIA NIM / OpenAI Uyumlu)</h4>
            <p class="subtitle">NVIDIA ücretsiz API (<code>integrate.api.nvidia.com/v1</code>), OpenAI veya yerel Ollama anahtarınızı girerek WasmOS AI Asistanı'nı MCP araçlarıyla kullanabilirsiniz.</p>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 8px;">
              <button type="button" class="btn btn-sm ai-preset-btn" data-url="https://integrate.api.nvidia.com/v1" data-model="qwen/qwen4-35b-a3b">🟢 NVIDIA NIM</button>
              <button type="button" class="btn btn-sm ai-preset-btn" data-url="https://api.openai.com/v1" data-model="gpt-4o-mini">OpenAI</button>
              <button type="button" class="btn btn-sm ai-preset-btn" data-url="http://127.0.0.1:11434/v1" data-model="llama3.1">Ollama (Yerel)</button>
              <button type="button" id="btn-ai-fetch-models" class="btn btn-sm">↻ Modelleri Getir</button>
            </div>
            <div class="acc-form-grid">
              <div>
                <label class="field-label" for="ai-cfg-url">API Base URL</label>
                <input id="ai-cfg-url" class="modal-input" type="text" placeholder="https://integrate.api.nvidia.com/v1" />
              </div>
              <div>
                <label class="field-label" for="ai-cfg-model">Model</label>
                <input id="ai-cfg-model" class="modal-input" type="text" placeholder="qwen/qwen4-35b-a3b" />
                <select id="ai-cfg-model-select" class="modal-input" style="display:none;margin-top:4px;"></select>
              </div>
              <div style="grid-column:span 2;">
                <label class="field-label" for="ai-cfg-key">API Anahtarı (nvapi-... / sk-...)</label>
                <input id="ai-cfg-key" class="modal-input" type="password" placeholder="nvapi-..." />
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;margin-top:8px;">
              <button id="btn-ai-cfg-save" class="btn btn-primary btn-sm" type="button">Kaydet</button>
              <button id="btn-ai-open-win" class="btn btn-sm" type="button">🤖 AI Asistanı Aç</button>
              <span id="ai-cfg-status" class="subtitle-inline"></span>
            </div>
          </div>
          <div class="monitor-card" style="margin-top:10px;">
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
              <button class="btn btn-sm cp-open-win" data-win="win-fail2ban" style="display:none;">🚫 <span>Fail2ban</span></button>
            <button class="btn btn-sm cp-open-win" data-win="win-mail" style="display:none;">✉️ <span>Mail Server</span></button>
            <button class="btn btn-sm cp-open-win" data-win="win-k8s" style="display:none;">☸️ <span>Kubernetes</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-nginx">🌐 <span data-i18n="nginxTitle">Nginx Yönetimi</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-apps">📦 <span data-i18n="appsTitle">Apps &amp; Paketler</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-cleaner">🧹 <span data-i18n="cleanerTitle">Disk Temizleyici</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-logs">📜 <span data-i18n="logsTitle">Log İzleyici</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-cron">⏰ <span>Cron</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-terminal">>_ <span data-i18n="terminalTitle">Terminal</span></button>
              <button class="btn btn-sm cp-open-win" data-win="win-browser">🌍 <span data-i18n="browserTitle">Tarayıcı</span></button>
            </div>
          </div>
          <div id="cp-term-allowlist-card" class="monitor-card" style="display:none;margin-top:10px;">
            <h4>🛡️ Terminal Komut İzin Listesi (Sudo Allowlist)</h4>
            <p class="subtitle">Yalnızca <code>sudo</code> yetkili kullanıcılar güvenlik engelindeki komutlara (örn. <code>reboot</code>, <code>rm -rf /var/cache/</code>) buradan izin verebilir. Kısıtlı kullanıcılar bu listeden yararlanamaz.</p>
            <div style="display:flex;gap:8px;margin-top:8px;">
              <input id="cp-term-allow-input" class="modal-input" type="text" placeholder="Örn: reboot veya rm -rf /var/cache/" style="flex:1;" />
              <button id="btn-cp-term-allow-add" class="btn btn-primary btn-sm" type="button">+ İzin Ver</button>
            </div>
            <div id="cp-term-allow-list" class="acc-list" style="margin-top:10px;"></div>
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
    onOpen: () => {
      refreshLinuxUsersUI();
      loadMcpToolsIntoCp();
      refreshTermAllowlistUI();
    },
  });

  document.querySelectorAll(".ai-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const u = document.getElementById("ai-cfg-url");
      const m = document.getElementById("ai-cfg-model");
      if (u) u.value = btn.dataset.url || "";
      if (m) m.value = btn.dataset.model || "";
    });
  });

  document.getElementById("btn-ai-cfg-save")?.addEventListener("click", async () => {
    const baseUrl = document.getElementById("ai-cfg-url")?.value.trim() || "";
    const model = document.getElementById("ai-cfg-model")?.value.trim() || "";
    const apiKey = document.getElementById("ai-cfg-key")?.value.trim() || "";
    const { ok, data } = await apiJson("/api/ai/config", { baseUrl, model, apiKey });
    if (!ok) {
      showNotification(data.error || "AI ayarları kaydedilemedi", "error");
      return;
    }
    const keyEl = document.getElementById("ai-cfg-key");
    if (keyEl) keyEl.value = "";
    const st = document.getElementById("ai-cfg-status");
    if (st) st.textContent = data.hasKey ? `✓ Kayıtlı (${data.keyPreview})` : "Kaydedildi";
    showNotification("AI API ayarları kaydedildi.", "success");
  });

  document.getElementById("btn-ai-open-win")?.addEventListener("click", () => {
    openWindow("win-ai");
  });

  document.getElementById("btn-ai-fetch-models")?.addEventListener("click", async () => {
    const baseUrl = document.getElementById("ai-cfg-url")?.value.trim() || "";
    const sel = document.getElementById("ai-cfg-model-select");
    const inp = document.getElementById("ai-cfg-model");
    if (!sel) return;
    const res = await fetch(apiUrl(`/api/ai/models?baseUrl=${encodeURIComponent(baseUrl)}`), { headers: apiHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showNotification(data.error || "Modeller alınamadı", "error");
      return;
    }
    const list = data.models || [];
    sel.innerHTML = `<option value="">-- Model Seç (${list.length}) --</option>`;
    for (const m of list) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.tools ? `🔧 ${m.id}` : m.id;
      sel.appendChild(opt);
    }
    sel.style.display = "block";
    sel.onchange = () => {
      if (sel.value && inp) inp.value = sel.value;
    };
    showNotification(`${list.length} aktif model listelendi.`, "success");
  });

  document.getElementById("btn-cp-term-allow-add")?.addEventListener("click", async () => {
    const inp = document.getElementById("cp-term-allow-input");
    const pat = inp ? inp.value.trim() : "";
    if (!pat) return;
    const { ok, data } = await apiJson("/api/term/allowlist", { action: "add", pattern: pat });
    if (!ok) {
      showNotification(data.error || "Eklenemedi", "error");
      return;
    }
    if (inp) inp.value = "";
    showNotification(`"${pat}" terminal izin listesine eklendi.`, "success");
    refreshTermAllowlistUI();
  });

  document.querySelectorAll(".cp-nav-item").forEach((btn) => {
    btn.onclick = () => switchCpSection(btn.dataset.cp);
  });
  document.getElementById("cp-lang-tr").onclick = () => setLang("tr");
  document.getElementById("cp-lang-en").onclick = () => setLang("en");
  document.getElementById("cp-theme-default").onclick = () => setTheme("default");
  document.getElementById("cp-theme-mono").onclick = () => setTheme("mono");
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
  };

  if (!document.getElementById("vps-deploy-modal")) {
    const m = document.createElement("div");
    m.id = "vps-deploy-modal";
    m.className = "modal-overlay";
    m.style.cssText = "display:none;z-index:9500;";
    m.innerHTML = `
      <div class="modal-card" style="max-width:440px;">
        <h3 data-i18n="vpsDeployModalTitle">🚀 WasmOS Ajanı Kur & Bağlan</h3>
        <p id="vps-deploy-desc" class="subtitle" style="margin:6px 0 10px;"></p>
        <label class="field-label" data-i18n="accSshPassLabel">SSH Şifre (opsiyonel)</label>
        <input id="vps-deploy-pass" class="modal-input" type="password" placeholder="••••••" />
        <label class="field-label" style="margin-top:8px;" data-i18n="accSshKeyLabel">SSH Private Key (opsiyonel)</label>
        <textarea id="vps-deploy-key" class="modal-input" rows="3" style="resize:vertical;font-family:monospace;font-size:11px;" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea>
        <p class="subtitle-inline" style="margin:4px 0 8px;" data-i18n="vpsDeployKeyHint">Mac'inizdeki ~/.ssh/id_ed25519 anahtarı varsa ikisini de boş bırakabilirsiniz.</p>
        <p id="vps-deploy-status" class="subtitle-inline" style="min-height:16px;margin-bottom:4px;"></p>
        <p id="vps-deploy-error" class="warning"></p>
        <div class="modal-actions">
          <button id="vps-deploy-cancel" class="btn btn-sm" data-i18n="cancel">İptal</button>
          <button id="vps-deploy-submit" class="btn btn-primary btn-sm" data-i18n="vpsDeployConfirmBtn">🚀 Kur & Bağlan</button>
        </div>
      </div>
    `;
    document.body.appendChild(m);

    document.getElementById("vps-deploy-cancel").onclick = () => {
      pendingDeployAccount = null;
      m.style.display = "none";
    };

    document.getElementById("vps-deploy-submit").onclick = async () => {
      if (!pendingDeployAccount) return;
      const acc = pendingDeployAccount;
      const password = document.getElementById("vps-deploy-pass").value;
      const privateKey = document.getElementById("vps-deploy-key").value.trim();
      const stEl = document.getElementById("vps-deploy-status");
      const errEl = document.getElementById("vps-deploy-error");
      const btn = document.getElementById("vps-deploy-submit");
      errEl.textContent = "";
      stEl.textContent = t("deployingMsg");
      stEl.style.color = "#8b949e";
      btn.disabled = true;
      try {
        const res = await fetch("/api/vps/deploy", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            host: acc.vpsHost,
            sshPort: acc.sshPort || 22,
            sshUser: acc.sshUser || "ubuntu",
            tunnelPort: acc.tunnelPort || 9091,
            password,
            privateKey,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errEl.textContent = data.error || "Deploy failed";
          stEl.textContent = "";
          return;
        }
        acc.endpoint = data.proxyPath ? `${window.location.origin}${data.proxyPath}` : `http://localhost:${acc.tunnelPort || 9091}`;
        saveAccounts();
        stEl.textContent = `✓ ${data.remoteDir}`;
        stEl.style.color = "#3fb950";
        m.style.display = "none";
        pendingDeployAccount = null;
        await applyAccountSwitch(acc);
      } catch (err) {
        errEl.textContent = err.message || String(err);
        stEl.textContent = "";
      } finally {
        btn.disabled = false;
      }
    };
  }

  if (!document.getElementById("acc-delete-modal")) {
    const dm = document.createElement("div");
    dm.id = "acc-delete-modal";
    dm.className = "modal-overlay";
    dm.style.cssText = "display:none;z-index:9500;";
    dm.innerHTML = `
      <div class="modal-card" style="max-width:440px;">
        <h3 data-i18n="accDelModalTitle">Hesabı Sil</h3>
        <p id="acc-del-desc" class="subtitle" style="margin:6px 0 10px;"></p>
        <p id="acc-del-status" class="subtitle-inline" style="min-height:14px;margin-bottom:4px;"></p>
        <p id="acc-del-error" class="warning"></p>
        <div class="modal-actions" style="flex-wrap:wrap;gap:6px;">
          <button id="acc-del-cancel" class="btn btn-sm" data-i18n="cancel">İptal</button>
          <button id="acc-del-local-only" class="btn btn-sm" data-i18n="accDelLocalOnlyBtn">Yalnızca Listeden Kaldır</button>
          <button id="acc-del-with-remote" class="btn btn-sm btn-danger" data-i18n="accDelWithRemoteBtn">🗑 Sunucudan da Sil</button>
        </div>
      </div>
    `;
    document.body.appendChild(dm);

    const removeLocalAcc = (acc) => {
      const next = getAccountsList().filter((a) => a.id !== acc.id);
      setAccountsList(next);
      if (getActiveAccountId() === acc.id && next[0]) setActiveAccountId(next[0].id);
      saveAccounts();
      renderAccountUI();
    };

    document.getElementById("acc-del-cancel").onclick = () => {
      pendingDeleteAccount = null;
      dm.style.display = "none";
    };
    document.getElementById("acc-del-local-only").onclick = () => {
      if (!pendingDeleteAccount) return;
      const acc = pendingDeleteAccount;
      pendingDeleteAccount = null;
      dm.style.display = "none";
      removeLocalAcc(acc);
    };
    document.getElementById("acc-del-with-remote").onclick = async () => {
      if (!pendingDeleteAccount) return;
      const acc = pendingDeleteAccount;
      const st = document.getElementById("acc-del-status");
      const errEl = document.getElementById("acc-del-error");
      const btn = document.getElementById("acc-del-with-remote");
      errEl.textContent = "";
      st.textContent = t("loading");
      btn.disabled = true;
      try {
        const res = await fetch("/api/vps/uninstall", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            host: acc.vpsHost,
            sshPort: acc.sshPort || 22,
            sshUser: acc.sshUser || "ubuntu",
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errEl.textContent = data.error || "Uninstall failed";
          st.textContent = "";
          return;
        }
        pendingDeleteAccount = null;
        dm.style.display = "none";
        removeLocalAcc(acc);
      } catch (err) {
        errEl.textContent = err.message || String(err);
        st.textContent = "";
      } finally {
        btn.disabled = false;
      }
    };
  }

  const pinModal = document.getElementById("pin-modal");
  if (pinModal) pinModal.style.zIndex = "9500";

  document.getElementById("btn-toggle-login-form")?.addEventListener("click", () => {
    const f = document.getElementById("login-conn-form");
    if (f) f.style.display = f.style.display === "none" ? "block" : "none";
  });

  document.getElementById("pop-logout")?.addEventListener("click", () => {
    document.getElementById("account-popover").style.display = "none";
    logoutToLoginScreen();
  });

  document.getElementById("btn-toggle-new-linux-user")?.addEventListener("click", () => {
    const f = document.getElementById("cp-linux-user-form");
    if (f) f.style.display = f.style.display === "none" ? "block" : "none";
  });

  document.getElementById("btn-toggle-new-linux-group")?.addEventListener("click", () => {
    const f = document.getElementById("cp-linux-group-form");
    if (f) f.style.display = f.style.display === "none" ? "block" : "none";
  });

  document.getElementById("btn-create-linux-user")?.addEventListener("click", async () => {
    const username = document.getElementById("lu-username").value.trim();
    const uCheck = validateLinuxName(username, "Kullanıcı Adı");
    if (!uCheck.ok) {
      document.getElementById("lu-form-error").textContent = uCheck.error;
      showNotification(uCheck.error, "warn", "Geçersiz Giriş");
      return;
    }
    const password = document.getElementById("lu-password").value;
    const homeDir = document.getElementById("lu-home").value.trim();
    const theme = document.getElementById("lu-theme")?.value || "default";
    const grantSudo = document.getElementById("lu-sudo").checked;
    const errEl = document.getElementById("lu-form-error");
    const stEl = document.getElementById("lu-form-status");
    errEl.textContent = "";
    stEl.textContent = t("loading");
    const { ok, data } = await apiJson("/api/users/create", { username, password, homeDir, grantSudo, theme });
    if (!ok) {
      errEl.textContent = data.error || "Failed";
      stEl.textContent = "";
      return;
    }
    document.getElementById("lu-username").value = "";
    document.getElementById("lu-password").value = "";
    document.getElementById("lu-home").value = "";
    document.getElementById("lu-sudo").checked = false;
    stEl.textContent = `✓ ${data.username}`;
    stEl.style.color = "#3fb950";
    const uForm = document.getElementById("cp-linux-user-form");
    if (uForm) uForm.style.display = "none";
    showNotification(`"${data.username}" kullanıcısı oluşturuldu.`, "success");
    await refreshLinuxUsersUI();
    renderAccountUI();
  });

  document.getElementById("btn-create-linux-group")?.addEventListener("click", async () => {
    const name = document.getElementById("lg-name").value.trim();
    const dirPath = document.getElementById("lg-dir").value.trim();
    const createDir = Boolean(document.getElementById("lg-create-dir")?.checked);
    const gCheck = validateLinuxName(name, "Grup Adı");
    if (!gCheck.ok) {
      showNotification(gCheck.error, "warn", "Geçersiz Grup Adı");
      return;
    }
    const { ok, data } = await apiJson("/api/groups/create", { name, dirPath, createDir });
    if (!ok) {
      showNotification(data.error || "Grup oluşturulamadı", "error");
      return;
    }
    document.getElementById("lg-name").value = "";
    document.getElementById("lg-dir").value = "";
    const gForm = document.getElementById("cp-linux-group-form");
    if (gForm) gForm.style.display = "none";
    showNotification(`"${name}" grubu oluşturuldu.`, "success");
    await refreshLinuxGroupsUI();
  });

  // Live input validation bindings
  bindStrictIntInput(document.getElementById("acc-ssh-port"), { min: 1, max: 65535, label: "SSH Portu" });
  bindStrictIntInput(document.getElementById("acc-pin"), { min: 0, max: 99999999, allowEmpty: true, label: "PIN" });
  bindHostInput(document.getElementById("acc-host"), "VPS IP / Host");
  bindLinuxNameInput(document.getElementById("lu-username"), "Kullanıcı Adı");
  bindLinuxNameInput(document.getElementById("lg-name"), "Grup Adı");
  bindLinuxNameInput(document.getElementById("acc-ssh-user"), "SSH Kullanıcısı");

  const resetAccountForm = () => {
    editingAccountId = null;
    document.getElementById("acc-name").value = "";
    document.getElementById("acc-host").value = "";
    document.getElementById("acc-pin").value = "";
    document.getElementById("acc-form-error").textContent = "";
    const titleEl = document.getElementById("login-form-title");
    if (titleEl) titleEl.textContent = t("addConnTitle");
    document.getElementById("btn-add-account").textContent = t("saveBtn");
    document.getElementById("btn-cancel-edit-account").style.display = "none";
    const f = document.getElementById("login-conn-form");
    if (f) f.style.display = "none";
  };

  document.getElementById("btn-cancel-edit-account").onclick = resetAccountForm;

  document.getElementById("btn-add-account").onclick = () => {
    const name = document.getElementById("acc-name").value.trim();
    const type = document.getElementById("acc-type").value;
    const pin = document.getElementById("acc-pin").value.trim();
    const vpsHost = document.getElementById("acc-host").value.trim();
    const sshUser = document.getElementById("acc-ssh-user").value.trim() || "ubuntu";
    const sshPort = Number(document.getElementById("acc-ssh-port").value) || 22;
    const errEl = document.getElementById("acc-form-error");
    if (!name || (type === "remote" && !vpsHost)) {
      errEl.textContent = t("enterNameErr");
      return;
    }
    errEl.textContent = "";
    const list = getAccountsList();
    const tunnelKey = `${sshUser}_${vpsHost}_${sshPort}`.replace(/[^a-zA-Z0-9._-]/g, "_");
    const remoteEndpoint = `${window.location.origin}/vps-tunnel/${tunnelKey}`;
    if (editingAccountId) {
      const target = list.find((a) => a.id === editingAccountId);
      if (target) {
        Object.assign(target, {
          name,
          type,
          vpsHost: type === "remote" ? vpsHost : "",
          sshUser: type === "remote" ? sshUser : "",
          sshPort: type === "remote" ? sshPort : 22,
          endpoint: type === "remote" ? remoteEndpoint : "",
          pinHash: pin ? hashPinWithWasm(pin) : target.pinHash,
        });
      }
    } else {
      list.push({
        id: `acc-${Date.now()}`,
        name,
        type,
        vpsHost: type === "remote" ? vpsHost : "",
        sshUser: type === "remote" ? sshUser : "",
        sshPort: type === "remote" ? sshPort : 22,
        endpoint: type === "remote" ? remoteEndpoint : "",
        pinHash: pin ? hashPinWithWasm(pin) : "",
      });
    }
    saveAccounts();
    resetAccountForm();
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

  document.getElementById("btn-storage-sqlite").onclick = async () => {
    const infoEl = document.getElementById("cp-storage-info");
    try {
      const res = await switchServerStorageMode("sqlite");
      infoEl.textContent = `✓ SQLite aktif (${res.dbPath})`;
      infoEl.style.color = "#3fb950";
    } catch (err) {
      infoEl.textContent = err.message;
      infoEl.style.color = "#f85149";
    }
  };
  document.getElementById("btn-storage-local").onclick = async () => {
    const infoEl = document.getElementById("cp-storage-info");
    try {
      await switchServerStorageMode("localstorage");
      infoEl.textContent = "✓ LocalStorage aktif";
      infoEl.style.color = "#8b949e";
    } catch (err) {
      infoEl.textContent = err.message;
      infoEl.style.color = "#f85149";
    }
  };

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

  renderLoginConnections();
  renderAccountUI();
}

export function renderLoginConnections() {
  const list = document.getElementById("login-conn-list");
  if (!list) return;
  const accountsList = getAccountsList();
  list.innerHTML = "";

  if (accountsList.length === 0) {
    list.innerHTML = `<div class="empty" style="padding:12px;">${t("noConnectionsYet")}</div>`;
    const form = document.getElementById("login-conn-form");
    if (form) form.style.display = "block";
    return;
  }

  for (const acc of accountsList) {
    const row = document.createElement("div");
    row.className = "acc-row";
    const metaText =
      acc.type === "remote" && acc.vpsHost
        ? `${escapeHtml(acc.sshUser || "ubuntu")}@${escapeHtml(maskIP(acc.vpsHost))}:${acc.sshPort || 22}`
        : `${acc.type} • ${escapeHtml(acc.endpoint || window.location.origin)}`;
    row.innerHTML = `
      <div>
        <div><strong>${escapeHtml(acc.name)}</strong> ${acc.pinHash ? "🔒" : ""}</div>
        <div class="acc-row-meta">${metaText}</div>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-sm btn-primary conn-go-btn">${t("dbConnectBtn")}</button>
        <button class="btn btn-sm conn-edit-btn">${t("editBtn")}</button>
        ${accountsList.length > 1 ? `<button class="btn btn-sm btn-danger conn-del-btn">${t("deleteBtn")}</button>` : ""}
      </div>
    `;
    row.querySelector(".conn-go-btn").onclick = () => requestSwitchAccount(acc);
    row.querySelector(".conn-edit-btn").onclick = () => {
      editingAccountId = acc.id;
      document.getElementById("login-conn-form").style.display = "block";
      document.getElementById("acc-name").value = acc.name || "";
      document.getElementById("acc-type").value = acc.type || "local";
      const isRemote = acc.type === "remote";
      document.getElementById("acc-vps-fields").style.display = isRemote ? "grid" : "none";
      if (isRemote) {
        document.getElementById("acc-host").value = acc.vpsHost || "";
        document.getElementById("acc-ssh-user").value = acc.sshUser || "ubuntu";
        document.getElementById("acc-ssh-port").value = acc.sshPort || 22;
      }
      document.getElementById("acc-pin").value = "";
      const titleEl = document.getElementById("login-form-title");
      if (titleEl) titleEl.textContent = t("editAccountTitle");
      document.getElementById("btn-cancel-edit-account").style.display = "inline-flex";
    };
    row.querySelector(".conn-del-btn")?.addEventListener("click", () => {
      if (acc.type === "remote" && acc.vpsHost) {
        pendingDeleteAccount = acc;
        const dm = document.getElementById("acc-delete-modal");
        document.getElementById("acc-del-desc").textContent =
          `"${acc.name}" (${acc.sshUser || "ubuntu"}@${acc.vpsHost}) bağlantısını silerken sunucudaki WasmOS ajanını da kaldırmak ister misiniz?`;
        document.getElementById("acc-del-status").textContent = "";
        document.getElementById("acc-del-error").textContent = "";
        dm.style.display = "flex";
        return;
      }
      const next = getAccountsList().filter((a) => a.id !== acc.id);
      setAccountsList(next);
      if (getActiveAccountId() === acc.id) setActiveAccountId(next[0].id);
      saveAccounts();
      renderLoginConnections();
    });
    list.appendChild(row);
  }
}

export async function refreshLinuxUsersUI() {
  const list = document.getElementById("linux-users-list");
  const form = document.getElementById("cp-linux-user-form");
  const notice = document.getElementById("cp-no-superuser-msg");
  const { ok, data } = await apiJson("/api/users/list");
  if (!ok) {
    if (list) list.innerHTML = `<div class="empty">-</div>`;
    return;
  }
  setIsSuperUser(Boolean(data.isSuperUser));
  if (!getActiveLinuxUser() && data.effectiveUser) {
    setActiveLinuxUser(data.effectiveUser);
  }
  cachedLinuxUsers = data.users || [];

  const toggleBtn = document.getElementById("btn-toggle-new-linux-user");
  if (toggleBtn) toggleBtn.style.display = getIsSuperUser() ? "inline-flex" : "none";
  if (form && !getIsSuperUser()) form.style.display = "none";
  if (notice) notice.style.display = getIsSuperUser() ? "none" : "block";
  if (!list) return;

  list.innerHTML = "";
  const activeUser = getActiveLinuxUser() || data.effectiveUser;
  for (const u of cachedLinuxUsers) {
    const isCur = u.username === activeUser;
    const row = document.createElement("div");
    row.className = "acc-row";
    row.innerHTML = `
      <div>
        <div><strong>${escapeHtml(u.username)}</strong> ${u.isSudo ? `<span class="perm-badge" style="color:#d2a8ff;">sudo</span>` : ""}</div>
        <div class="acc-row-meta">UID ${u.uid} • ${escapeHtml(u.home || "-")}</div>
      </div>
      <div style="display:flex;gap:6px;">
        ${isCur ? `<span class="perm-badge" style="color:#3fb950;">${t("activeTag")}</span>` : getIsSuperUser() ? `<button class="btn btn-sm lu-sw-btn">${t("switchBtn")}</button>` : ""}
        ${getIsSuperUser() ? `<button class="btn btn-sm lu-quota-btn" title="Disk/RAM/CPU Kotası">Kota</button>` : ""}
        ${getIsSuperUser() && u.username !== "root" && u.username !== data.processUser ? `<button class="btn btn-sm btn-danger lu-del-btn">${t("deleteBtn")}</button>` : ""}
      </div>
    `;
    row.querySelector(".lu-sw-btn")?.addEventListener("click", () => switchLinuxUserOnCurrentServer(u.username));
    row.querySelector(".lu-quota-btn")?.addEventListener("click", async () => {
      const lres = await fetch(apiUrl(`/api/users/limits?user=${encodeURIComponent(u.username)}`), { headers: apiHeaders() });
      const cur = await lres.json().catch(() => ({}));
      const diskStr = prompt(`${u.username} — Disk Kotası (MB, 0 = sınırsız) [Kullanılan: ${cur.diskUsedMB || 0} MB]:`, String(cur.diskMB || 0));
      if (diskStr === null) return;
      const memStr = prompt(`${u.username} — RAM Limiti (MB, 0 = sınırsız):`, String(cur.memMB || 0));
      if (memStr === null) return;
      const cpuStr = prompt(`${u.username} — CPU Limiti (%, 0 = sınırsız):`, String(cur.cpuPct || 0));
      if (cpuStr === null) return;
      const sres = await apiJson("/api/users/limits", {
        username: u.username,
        diskMB: Number(diskStr) || 0,
        memMB: Number(memStr) || 0,
        cpuPct: Number(cpuStr) || 0,
      });
      if (!sres.ok) showNotification(sres.data.error || "Kota kaydedilemedi", "error");
      else showNotification(`${u.username} kotaları güncellendi.`, "success");
    });
    row.querySelector(".lu-del-btn")?.addEventListener("click", async () => {
      if (!confirm(`"${u.username}" Linux kullanıcısı sunucudan silinsin mi?`)) return;
      const res = await apiJson("/api/users/delete", { username: u.username, removeHome: false });
      if (!res.ok) {
        showNotification(res.data.error || "Delete failed", "error");
        return;
      }
      if (getActiveLinuxUser() === u.username) {
        await switchLinuxUserOnCurrentServer(data.processUser);
      } else {
        await refreshLinuxUsersUI();
        renderAccountUI();
      }
    });
    list.appendChild(row);
  }
  await refreshLinuxGroupsUI();
}

export async function refreshLinuxGroupsUI() {
  const list = document.getElementById("linux-groups-list");
  const form = document.getElementById("cp-linux-group-form");
  if (!list) return;
  const toggleGrpBtn = document.getElementById("btn-toggle-new-linux-group");
  if (toggleGrpBtn) toggleGrpBtn.style.display = getIsSuperUser() ? "inline-flex" : "none";
  if (form && !getIsSuperUser()) form.style.display = "none";
  try {
    const res = await fetch(apiUrl("/api/groups/list"), { headers: apiHeaders() });
    if (!res.ok) {
      list.innerHTML = `<div class="empty">-</div>`;
      return;
    }
    const data = await res.json();
    const groups = data.groups || [];
    if (groups.length === 0) {
      list.innerHTML = `<div class="empty">Grup bulunamadı.</div>`;
      return;
    }
    list.innerHTML = "";
    for (const g of groups) {
      const row = document.createElement("div");
      row.className = "acc-row";
      const membersTxt = (g.members || []).length > 0 ? g.members.join(", ") : "-";
      const dirsTxt = (g.dirs || []).length > 0 ? g.dirs.join(", ") : "-";
      row.innerHTML = `
        <div>
          <div><strong>${escapeHtml(g.name)}</strong> <span class="perm-badge">GID ${g.gid}</span></div>
          <div class="acc-row-meta">Üyeler: ${escapeHtml(membersTxt)} • Klasörler: ${escapeHtml(dirsTxt)}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${getIsSuperUser() ? `<button class="btn btn-sm lg-add-mem-btn">+ Üye</button>` : ""}
          ${getIsSuperUser() ? `<button class="btn btn-sm lg-rem-mem-btn">- Üye</button>` : ""}
          ${getIsSuperUser() && !["root", "sudo", "wheel", "admin"].includes(g.name) ? `<button class="btn btn-sm btn-danger lg-del-btn">Sil</button>` : ""}
        </div>
      `;
      row.querySelector(".lg-add-mem-btn")?.addEventListener("click", async () => {
        const username = prompt(`"${g.name}" grubuna eklenecek Linux kullanıcısı:`);
        if (!username) return;
        const r = await apiJson("/api/groups/member", { group: g.name, username: username.trim(), action: "add" });
        if (!r.ok) showNotification(r.data.error || "Eklenemedi", "error");
        else { showNotification(`${username.trim()} → ${g.name} eklendi.`, "success"); refreshLinuxGroupsUI(); }
      });
      row.querySelector(".lg-rem-mem-btn")?.addEventListener("click", async () => {
        const username = prompt(`"${g.name}" grubundan çıkarılacak Linux kullanıcısı:`);
        if (!username) return;
        const r = await apiJson("/api/groups/member", { group: g.name, username: username.trim(), action: "remove" });
        if (!r.ok) showNotification(r.data.error || "Çıkarılamadı", "error");
        else { showNotification(`${username.trim()} ← ${g.name} çıkarıldı.`, "success"); refreshLinuxGroupsUI(); }
      });
      row.querySelector(".lg-del-btn")?.addEventListener("click", async () => {
        if (!confirm(`"${g.name}" grubu silinsin mi?`)) return;
        const r = await apiJson("/api/groups/delete", { name: g.name });
        if (!r.ok) showNotification(r.data.error || "Silinemedi", "error");
        else { showNotification(`${g.name} grubu silindi.`, "success"); refreshLinuxGroupsUI(); }
      });
      list.appendChild(row);
    }
  } catch {
    list.innerHTML = `<div class="empty">-</div>`;
  }
}

export function renderAccountUI() {
  renderLoginConnections();
  const active = getActiveAccount();
  const activeUser = getActiveLinuxUser() || active.sshUser || "user";
  const topUser = document.getElementById("topbar-user");
  if (topUser) topUser.textContent = `${activeUser}@${active.name}`;

  const switcher = document.getElementById("account-switcher-list");
  if (!switcher) return;
  switcher.innerHTML = "";

  const usersToShow = getIsSuperUser() && cachedLinuxUsers.length > 0
    ? cachedLinuxUsers
    : [{ username: activeUser, isSudo: getIsSuperUser() }];

  for (const u of usersToShow) {
    const isCur = u.username === activeUser;
    const swBtn = document.createElement("button");
    swBtn.className = `acc-switch-item ${isCur ? "current" : ""}`;
    swBtn.innerHTML = `<span>${isCur ? "●" : "○"} ${escapeHtml(u.username)}</span><span>${u.isSudo ? "sudo" : "user"}</span>`;
    swBtn.onclick = () => {
      document.getElementById("account-popover").style.display = "none";
      if (!isCur && getIsSuperUser()) switchLinuxUserOnCurrentServer(u.username);
    };
    switcher.appendChild(swBtn);
  }
}

function syncRestrictedAppsVisibility() {
  const activeU = getActiveLinuxUser();
  const uObj = cachedLinuxUsers.find((u) => u.username === activeU);
  const isEffSuper = uObj ? Boolean(uObj.isSudo) : getIsSuperUser();
  ["win-ufw", "win-apps", "win-cleaner"].forEach((winId) => {
    const icon = document.querySelector(`.desktop-icon[data-open="${winId}"]`);
    const dock = document.querySelector(`.dock-item[data-dock="${winId}"]`);
    if (icon) icon.style.display = isEffSuper ? "flex" : "none";
    if (dock) dock.style.display = isEffSuper ? "flex" : "none";
    if (!isEffSuper && document.getElementById(winId)?.style.display !== "none") {
      closeWindow(winId);
    }
  });
}

async function switchLinuxUserOnCurrentServer(username) {
  const acc = getActiveAccount();
  const prevKey = `${acc.id}:${getActiveLinuxUser()}`;
  const openIds = Array.from(document.querySelectorAll(".os-window"))
    .filter((w) => w.style.display !== "none" && w.id !== "win-accounts")
    .map((w) => w.id);
  accountWindowMemory.set(prevKey, openIds);
  openIds.forEach((id) => closeWindow(id));

  setActiveLinuxUser(username);
  await loadSysInfo();
  await refreshLinuxUsersUI();
  syncRestrictedAppsVisibility();
  renderAccountUI();
  await loadServerStorageState();
  reloadDbConnectionsFromStorage();
  loadAIHistory();
  refreshAIStatusBanner();
  renderDesktopProjects();
  renderAllowedHostsUI();
  refreshStorageInfo();
  syncAccountTermCwd();
  await checkNginxAvailability();
  await checkFail2banAvailability();
    await checkMailAvailability();
    await checkK8sAvailability();
  await checkApacheAvailability();
  runtime.fileManagers.forEach((fm) => { fm.path = "/"; fm.refresh(); });

  const nextKey = `${acc.id}:${username}`;
  (accountWindowMemory.get(nextKey) || []).forEach((id) => openWindow(id));
}

function logoutToLoginScreen() {
  Array.from(document.querySelectorAll(".os-window")).forEach((w) => {
    if (w.style.display !== "none") closeWindow(w.id);
  });
  setActiveLinuxUser("");
  setIsSuperUser(false);
  cachedLinuxUsers = [];
  const login = document.getElementById("os-login-screen");
  if (login) login.style.display = "flex";
  renderLoginConnections();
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

function openVpsDeployModal(acc) {
  pendingDeployAccount = acc;
  const m = document.getElementById("vps-deploy-modal");
  if (!m) return;
  document.getElementById("vps-deploy-desc").textContent =
    `"${acc.name}" (${acc.sshUser || "ubuntu"}@${acc.vpsHost}:${acc.sshPort || 22}) sunucusunda WasmOS ajanı kurulu değil veya bağlanılamadı. Şimdi kurup bağlanalım mı?`;
  document.getElementById("vps-deploy-pass").value = "";
  document.getElementById("vps-deploy-key").value = "";
  document.getElementById("vps-deploy-status").textContent = "";
  document.getElementById("vps-deploy-error").textContent = "";
  m.style.display = "flex";
}

async function applyAccountSwitch(acc) {
  const loginSt = document.getElementById("login-conn-status");
  const loginErr = document.getElementById("login-conn-error");
  if (loginErr) loginErr.textContent = "";
  if (loginSt) loginSt.textContent = t("loading");

  setActiveAccountId(acc.id);
  setActiveLinuxUser("");
  saveAccounts();
  const topUser = document.getElementById("topbar-user");
  if (topUser) topUser.textContent = `${acc.name} (...)`;
  let online = await loadSysInfo();
  if (!online && acc.type === "remote" && acc.vpsHost) {
    try {
      const cres = await fetch("/api/vps/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host: acc.vpsHost,
          sshPort: acc.sshPort || 22,
          sshUser: acc.sshUser || "ubuntu",
          tunnelPort: acc.tunnelPort || 9090,
        }),
      });
      if (cres.ok) {
        const cdata = await cres.json().catch(() => ({}));
        if (cdata.proxyPath) {
          acc.endpoint = `${window.location.origin}${cdata.proxyPath}`;
          saveAccounts();
        }
        online = await loadSysInfo();
      }
    } catch {}
  }
  if (!online && acc.type === "remote" && acc.vpsHost) {
    if (loginSt) loginSt.textContent = "";
    openVpsDeployModal(acc);
    return;
  }
  if (!online) {
    if (loginErr) loginErr.textContent = "Server unreachable";
    if (loginSt) loginSt.textContent = "";
    return;
  }

  await refreshLinuxUsersUI();
  syncRestrictedAppsVisibility();
  renderAccountUI();
  await loadLiveMetrics();
  await loadListeningPorts();
  await loadServerStorageState();
  reloadDbConnectionsFromStorage();
  loadAIHistory();
  refreshAIStatusBanner();
  renderDesktopProjects();
  renderAllowedHostsUI();
  refreshStorageInfo();
  syncAccountTermCwd();
  await checkNginxAvailability();
  await checkFail2banAvailability();
    await checkMailAvailability();
    await checkK8sAvailability();
  await checkApacheAvailability();
  runtime.fileManagers.forEach((fm) => { fm.path = "/"; fm.refresh(); });

  if (loginSt) loginSt.textContent = "";
  const loginScreen = document.getElementById("os-login-screen");
  if (loginScreen) loginScreen.style.display = "none";
}

export function switchCpSection(section) {
  document.querySelectorAll(".cp-nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.cp === section);
  });
  ["accounts", "appearance", "backup", "browserPerms", "mcp", "tools"].forEach((s) => {
    const el = document.getElementById(`cp-pane-${s}`);
    if (el) el.style.display = s === section ? "flex" : "none";
  });
  if (section === "accounts") refreshLinuxUsersUI();
  if (section === "browserPerms") renderAllowedHostsUI();
  if (section === "tools") refreshTermAllowlistUI();
  if (section === "backup") refreshStorageInfo();
  if (section === "mcp") {
    loadMcpToolsIntoCp();
    refreshAIConfigUI();
  }
}

export async function refreshAIConfigUI() {
  try {
    const res = await fetch(apiUrl("/api/ai/config"), { headers: apiHeaders() });
    if (!res.ok) return;
    const data = await res.json();
    const u = document.getElementById("ai-cfg-url");
    const m = document.getElementById("ai-cfg-model");
    const st = document.getElementById("ai-cfg-status");
    if (u) u.value = data.baseUrl || "";
    if (m) m.value = data.model || "";
    if (st) st.textContent = data.hasKey ? `✓ Anahtar kayıtlı (${data.keyPreview})` : "Henüz anahtar girilmedi";
  } catch {}
}

export async function refreshTermAllowlistUI() {
  const card = document.getElementById("cp-term-allowlist-card");
  const listEl = document.getElementById("cp-term-allow-list");
  if (!card || !listEl) return;
  try {
    const res = await fetch(apiUrl("/api/term/allowlist"), { headers: apiHeaders() });
    if (!res.ok) {
      card.style.display = "none";
      return;
    }
    const data = await res.json();
    if (!data.isSuperUser) {
      card.style.display = "none";
      return;
    }
    card.style.display = "block";
    const items = data.allowlist || [];
    if (items.length === 0) {
      listEl.innerHTML = `<div class="empty">Henüz izin verilen istisna komut yok.</div>`;
      return;
    }
    listEl.innerHTML = "";
    for (const pat of items) {
      const row = document.createElement("div");
      row.className = "acc-row";
      row.innerHTML = `
        <code>${escapeHtml(pat)}</code>
        <button class="btn btn-sm btn-danger term-allow-del-btn" type="button">Sil</button>
      `;
      row.querySelector(".term-allow-del-btn")?.addEventListener("click", async () => {
        const r = await apiJson("/api/term/allowlist", { action: "remove", pattern: pat });
        if (!r.ok) {
          showNotification(r.data.error || "Silinemedi", "error");
          return;
        }
        showNotification(`"${pat}" izin listesinden kaldırıldı.`, "info");
        refreshTermAllowlistUI();
      });
      listEl.appendChild(row);
    }
  } catch {
    card.style.display = "none";
  }
}

async function refreshStorageInfo() {
  const infoEl = document.getElementById("cp-storage-info");
  if (!infoEl) return;
  try {
    const res = await fetch(apiUrl("/api/storage/status"));
    if (!res.ok) {
      infoEl.textContent = getActiveStorageMode();
      return;
    }
    const d = await res.json();
    const kb = ((d.sizeBytes || 0) / 1024).toFixed(1);
    infoEl.textContent = `${(d.mode || "localstorage").toUpperCase()} • ${d.dbPath} (${kb} KB) • ${d.counts?.projects || 0} proje, ${d.counts?.dbConnections || 0} DB`;
    infoEl.style.color = d.mode === "sqlite" ? "#3fb950" : "#8b949e";
  } catch {
    infoEl.textContent = "-";
  }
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
