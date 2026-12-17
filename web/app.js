let wasm = null;
let currentUser = "user";
let currentHostname = "linux";

// ============================================================
// Multi-Account & PIN Store
// ============================================================
const ACCOUNTS_STORAGE_KEY = "wasmos_accounts_v1";
const ACTIVE_ACCOUNT_KEY = "wasmos_active_account_v1";

function loadAccounts() {
  try {
    const raw = localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) return arr;
    }
  } catch {}
  return [
    {
      id: "acc-local",
      name: "Local",
      type: "local",
      endpoint: "",
      pinHash: "",
    },
  ];
}

let accountsList = loadAccounts();
let activeAccountId = localStorage.getItem(ACTIVE_ACCOUNT_KEY) || accountsList[0].id;

function getActiveAccount() {
  return accountsList.find((a) => a.id === activeAccountId) || accountsList[0];
}

function saveAccounts() {
  localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accountsList));
  localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccountId);
}

function apiUrl(path) {
  const acc = getActiveAccount();
  const base = (acc?.endpoint || "").replace(/\/+$/, "");
  return `${base}${path}`;
}

function hashPinWithWasm(pin) {
  if (!pin || !wasm) return "";
  const bytes = encoder.encode(`wasmos_pin:${pin}`);
  return withWasmBytes(bytes, (ptr, len) => {
    wasm.compute_sha256(ptr, len);
    return readWasmOutput();
  });
}
let currentFileBytes = null;
let currentFilePath = null;
let currentTab = "text";
let chmodTargetPath = null;
let activeFileMgrId = null;
let activeWinId = null;
let fileMgrCounter = 0;
let topZ = 20;

// ============================================================
// Portable User Profile & State Store (Background Ready)
// ============================================================
const PROFILE_STORAGE_KEY = "wasmos_profile_v1";
const DEFAULT_PROFILE = {
  schemaVersion: 1,
  updatedAt: null,
  preferences: {
    lang: localStorage.getItem("wasmos_lang") || "tr",
    fileManager: { viewMode: "list", sortBy: "name", sortAsc: true },
  },
  session: {
    terminal: { cwd: "/", history: [] },
    browser: { lastUrl: "localhost:8000/" },
    windows: {},
  },
};

function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_PROFILE);
    const parsed = JSON.parse(raw);
    return {
      schemaVersion: 1,
      updatedAt: parsed.updatedAt || null,
      preferences: {
        ...DEFAULT_PROFILE.preferences,
        ...(parsed.preferences || {}),
        fileManager: { ...DEFAULT_PROFILE.preferences.fileManager, ...(parsed.preferences?.fileManager || {}) },
      },
      session: {
        terminal: { ...DEFAULT_PROFILE.session.terminal, ...(parsed.session?.terminal || {}) },
        browser: { ...DEFAULT_PROFILE.session.browser, ...(parsed.session?.browser || {}) },
        windows: parsed.session?.windows || {},
      },
    };
  } catch {
    return structuredClone(DEFAULT_PROFILE);
  }
}

let userProfile = loadProfile();
let currentLang = userProfile.preferences.lang;
let profileSyncTimer = null;

function saveProfile() {
  userProfile.updatedAt = new Date().toISOString();
  localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(userProfile));
  localStorage.setItem("wasmos_lang", userProfile.preferences.lang);
  clearTimeout(profileSyncTimer);
  profileSyncTimer = setTimeout(() => {
    fetch("/api/profile/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(userProfile),
    }).catch(() => {});
  }, 400);
}

window.WasmOSProfile = {
  getState: () => structuredClone(userProfile),
  exportJSON: () => JSON.stringify(userProfile, null, 2),
  importJSON: (jsonStr) => {
    const incoming = JSON.parse(jsonStr);
    if (!incoming || incoming.schemaVersion !== 1) throw new Error("Unsupported profile schema");
    userProfile = incoming;
    currentLang = userProfile.preferences?.lang || "tr";
    saveProfile();
    applyLanguage();
  },
  exportBundleUrl: () => "/api/bundle/export",
};

const fileManagers = new Map(); // winId -> { id, path, refresh() }
const decoder = new TextDecoder("utf-8", { fatal: false });
const encoder = new TextEncoder();

// ============================================================
// i18n (TR / EN)
// ============================================================
const I18N = {
  tr: {
    desktop: "Masaüstü",
    snapLeft: "Aktif pencereyi sola yasla",
    snapRight: "Aktif pencereyi sağa yasla",
    tileAll: "⊞ Pencereleri Diz",
    controlCenter: "Kontrol Merkezi",
    fullscreen: "⛶ Tam Ekran",
    exitFullscreen: "✕ Tam Ekrandan Çık",
    dockerContainer: "Docker Linux Container",
    wasmEngine: "Rust WebAssembly Motoru",
    newFileWindow: "+ Yeni Dosya Yöneticisi",
    openMonitor: "📊 Sistem Monitörü",
    filesApp: "Dosyalar",
    filesTitle: "Dosyalar",
    inspectorIcon: "İnceleyici",
    monitorIcon: "Monitör",
    browserIcon: "Tarayıcı",
    terminalIcon: "Terminal",
    inspectorTitle: "İnceleyici",
    monitorTitle: "Sistem Monitörü",
    browserTitle: "Tarayıcı",
    terminalTitle: "Terminal",
    copyMcpBtn: "🤖 MCP Config Kopyala (/mcp)",
    mcpCopied: "✓ MCP Config kopyalandı!",
    hudTitle: "SİSTEM DURUMU",
    hudOs: "İşletim Sistemi",
    hudHost: "Sunucu / Host",
    hudWasm: "Wasm Belleği",
    hudPorts: "Açık Portlar",
    hudMcp: "MCP Sunucusu",
    liveResources: "Anlık Kaynak Kullanımı",
    monTabOverview: "Genel",
    monTabProcs: "Süreçler",
    monTabSecurity: "Ağ & Güvenlik",
    topProcesses: "En Çok Kaynak Kullanan Süreçler (ps)",
    systemdServices: "Servisler (systemd)",
    listeningPortsTitle: "Dinlenen Portlar (Sarı: Dışa Açık • Yeşil: Yerel)",
    sshAndSessions: "SSH Ayarları & Aktif Oturumlar",
    diskInodesTitle: "Disk & Inode Durumu (df -h / df -i)",
    filterPlaceholder: "Filtrele...",
    replacePlaceholder: "Yeni metin...",
    replaceAllBtn: "Tümünü Değiştir",
    unsavedTag: "● Kaydedilmemiş",
    renameTitle: "Yeniden Adlandır",
    newNameLabel: "Yeni Ad",
    renameBtn: "Ad",
    itemsWord: "öğe",
    totalWord: "Toplam",
    selectedWord: "Seçili",
    ctxOpenTerm: "Terminal Aç",
    ctxSysInfo: "Sistem Bilgisi",
    ctxOpen: "Aç",
    ctxInspect: "İncele",
    ctxDownload: "İndir",
    ctxPerms: "İzinler (chmod)",
    uploadBtn: "⬆ Yükle",
    ncModeBtn: "⇄ NC",
    ncLocalTitle: "💻 Downloads",
    ncPickFilesBtn: "+ Dosya Seç",
    ncPickHint: "Dosyaları buraya sürükleyin veya '+ Dosya Seç' ile ekleyin; ← ile VPS'ten indirilenler Downloads'a gider.",
    ncF5Copy: "Gönder → VPS",
    ncF6Pull: "← VPS'ten Al",
    ncF7Mkdir: "Klasör",
    ncF8Del: "Sil",
    uploadedMsg: "dosya VPS'e yüklendi",
    downloadedMsg: "dosya Local'e alındı",
    overwriteTitle: "Üzerine Yazma Onayı",
    overwriteDesc: "hedef konumda zaten mevcut. Üzerine yazılsın mı?",
    overwriteBtn: "Üzerine Yaz",
    infoBtn: "Bilgi",
    closeBtn: "Kapat",
    subfoldersWord: "Alt Klasör",
    filesWord: "Dosya",
    goBtn: "Git",
    demo8000Btn: "🚀 8000 Demo",
    openPortsLabel: "Dinlenen Portlar:",
    externalBlocked: "🔒 Güvenlik Engeli: İç tarayıcı yalnızca sunucu içi localhost / 127.0.0.1 portlarını açabilir. Dış URL'lere izin verilmez.",
    restrictedPort: "🔒 Güvenlik Engeli: Bu port (22 / 8080) güvenlik nedeniyle engellendi.",
    tabText: "Metin",
    tabEdit: "Düzenle",
    tabHex: "Wasm Hex Dump",
    saveBtn: "💾 Kaydet",
    metaKind: "Tür (Wasm Magic-Byte)",
    metaStats: "Boyut / Satır / Kelime",
    metaTime: "Wasm Süresi",
    searchPlaceholder: "Wasm belleğinde ara...",
    openAccounts: "⚙ Hesaplar / Denetim Masası",
    accountsHeader: "Hesaplar",
    manageAccounts: "⚙ Hesapları Yönet...",
    accountsWinTitle: "Denetim Masası — Hesaplar",
    savedAccountsTitle: "Kayıtlı Hesaplar",
    addAccountTitle: "+ Yeni Hesap Ekle",
    accNameLabel: "Hesap Adı",
    accTypeLabel: "Tür",
    accHostLabel: "VPS IP / Host",
    accSshUserLabel: "SSH Kullanıcı",
    accTunnelPortLabel: "Tünel Portu",
    accPinLabel: "PIN (4-6 hane, opsiyonel)",
    addAccountBtn: "Hesap Ekle",
    enterPinDesc: "Geçiş yapmak için PIN girin",
    unlockBtn: "Giriş",
    wrongPinErr: "Hatalı PIN!",
    switchBtn: "Geç",
    activeTag: "Aktif",
    benchTitle: "Wasm Hız Testi (1 MB SHA-256)",
    benchDesc: "Tarayıcıda 1 MB rastgele veriyi Wasm belleğine kopyalayıp SHA-256 hesaplar.",
    runBench: "Benchmark Çalıştır",
    chmodTitle: "İzin Düzenle",
    targetLabel: "Hedef:",
    wasmCalc: "Wasm Hesabı:",
    cancel: "İptal",
    apply: "Uygula",
    locationLabel: "Konum:",
    nameLabel: "Ad",
    contentLabel: "İçerik",
    create: "Oluştur",
    deleteTitle: "Silmeyi Onayla",
    deleteConfirmText: "Bu öğe kalıcı olarak silinecek:",
    deleteBtn: "Sil",
    newFolder: "+ Klasör",
    newFile: "+ Dosya",
    newWindowShort: "+ Pencere",
    refresh: "↻ Yenile",
    locations: "Konumlar",
    colName: "Ad",
    colSize: "Boyut",
    colPerms: "İzinler",
    colOwner: "Sahip",
    colAction: "İşlem",
    loading: "Yükleniyor...",
    emptyFolder: "Klasör boş",
    newFolderTitle: "Yeni Klasör Oluştur",
    newFileTitle: "Yeni Dosya Oluştur",
    enterNameErr: "Lütfen bir ad girin.",
    savedTag: "Kaydedildi",
    matches: "eşleşme",
    linesWord: "Satırlar",
    defaultFileContent: "Merhaba WasmOS!",
    inspectorEmpty: "<p><strong>Rust / WebAssembly Dosya İnceleyici</strong></p><p>Dosya Yöneticisi'nden bir dosyaya tıkladığınızda ham byte'lar Docker Linux container'dan çekilir ve tarayıcıdaki Wasm doğrusal belleğinde işlenir.</p>",
  },
  en: {
    desktop: "Desktop",
    snapLeft: "Snap active window left",
    snapRight: "Snap active window right",
    tileAll: "⊞ Tile Windows",
    controlCenter: "Control Center",
    fullscreen: "⛶ Fullscreen",
    exitFullscreen: "✕ Exit Fullscreen",
    dockerContainer: "Docker Linux Container",
    wasmEngine: "Rust WebAssembly Engine",
    newFileWindow: "+ New File Manager",
    openMonitor: "📊 System Monitor",
    filesApp: "Files",
    filesTitle: "Files",
    inspectorIcon: "Inspector",
    monitorIcon: "Monitor",
    browserIcon: "Browser",
    terminalIcon: "Terminal",
    inspectorTitle: "Inspector",
    monitorTitle: "System Monitor",
    browserTitle: "Browser",
    terminalTitle: "Terminal",
    copyMcpBtn: "🤖 Copy MCP Config (/mcp)",
    mcpCopied: "✓ MCP Config copied!",
    hudTitle: "SYSTEM STATUS",
    hudOs: "Operating System",
    hudHost: "Host",
    hudWasm: "Wasm Memory",
    hudPorts: "Listening Ports",
    hudMcp: "MCP Server",
    liveResources: "Live Resource Usage",
    monTabOverview: "Overview",
    monTabProcs: "Processes",
    monTabSecurity: "Network & Security",
    topProcesses: "Top Processes (ps)",
    systemdServices: "Services (systemd)",
    listeningPortsTitle: "Listening Ports (Yellow: Public • Green: Local)",
    sshAndSessions: "SSH Config & Active Sessions",
    diskInodesTitle: "Disk & Inode Usage (df -h / df -i)",
    filterPlaceholder: "Filter...",
    replacePlaceholder: "Replace with...",
    replaceAllBtn: "Replace All",
    unsavedTag: "● Unsaved",
    renameTitle: "Rename",
    newNameLabel: "New Name",
    renameBtn: "Rename",
    itemsWord: "items",
    totalWord: "Total",
    selectedWord: "Selected",
    ctxOpenTerm: "Open Terminal",
    ctxSysInfo: "System Info",
    ctxOpen: "Open",
    ctxInspect: "Inspect",
    ctxDownload: "Download",
    ctxPerms: "Permissions (chmod)",
    uploadBtn: "⬆ Upload",
    ncModeBtn: "⇄ NC",
    ncLocalTitle: "💻 Downloads",
    ncPickFilesBtn: "+ Pick Files",
    ncPickHint: "Drop files here or click '+ Pick Files'; files copied with ← save to Downloads.",
    ncF5Copy: "Copy → VPS",
    ncF6Pull: "← Copy to Local",
    ncF7Mkdir: "Mkdir",
    ncF8Del: "Delete",
    uploadedMsg: "file(s) uploaded to VPS",
    downloadedMsg: "file(s) copied to Local",
    overwriteTitle: "Overwrite Confirmation",
    overwriteDesc: "already exists at destination. Overwrite it?",
    overwriteBtn: "Overwrite",
    infoBtn: "Info",
    closeBtn: "Close",
    subfoldersWord: "Subfolders",
    filesWord: "Files",
    goBtn: "Go",
    demo8000Btn: "🚀 8000 Demo",
    openPortsLabel: "Listening Ports:",
    externalBlocked: "🔒 Security Block: Internal browser only allows local server ports (localhost / 127.0.0.1). External URLs are forbidden.",
    restrictedPort: "🔒 Security Block: Port 22 and 8080 are restricted.",
    tabText: "Text",
    tabEdit: "Edit",
    tabHex: "Wasm Hex Dump",
    saveBtn: "💾 Save",
    metaKind: "Type (Wasm Magic-Byte)",
    metaStats: "Size / Lines / Words",
    metaTime: "Wasm Time",
    searchPlaceholder: "Search in Wasm memory...",
    openAccounts: "⚙ Accounts / Control Panel",
    accountsHeader: "Accounts",
    manageAccounts: "⚙ Manage Accounts...",
    accountsWinTitle: "Control Panel — Accounts",
    savedAccountsTitle: "Saved Accounts",
    addAccountTitle: "+ Add New Account",
    accNameLabel: "Account Name",
    accTypeLabel: "Type",
    accHostLabel: "VPS IP / Host",
    accSshUserLabel: "SSH User",
    accTunnelPortLabel: "Tunnel Port",
    accPinLabel: "PIN (4-6 digits, optional)",
    addAccountBtn: "Add Account",
    enterPinDesc: "Enter PIN to switch account",
    unlockBtn: "Unlock",
    wrongPinErr: "Incorrect PIN!",
    switchBtn: "Switch",
    activeTag: "Active",
    benchTitle: "Wasm Benchmark (1 MB SHA-256)",
    benchDesc: "Copies 1 MB of data into Wasm linear memory and computes SHA-256.",
    runBench: "Run Benchmark",
    chmodTitle: "Edit Permissions",
    targetLabel: "Target:",
    wasmCalc: "Wasm Output:",
    cancel: "Cancel",
    apply: "Apply",
    locationLabel: "Location:",
    nameLabel: "Name",
    contentLabel: "Content",
    create: "Create",
    deleteTitle: "Confirm Delete",
    deleteConfirmText: "This item will be permanently deleted:",
    deleteBtn: "Delete",
    newFolder: "+ Folder",
    newFile: "+ File",
    newWindowShort: "+ Window",
    refresh: "↻ Refresh",
    locations: "Locations",
    colName: "Name",
    colSize: "Size",
    colPerms: "Permissions",
    colOwner: "Owner",
    colAction: "Action",
    loading: "Loading...",
    emptyFolder: "Folder is empty",
    newFolderTitle: "Create New Folder",
    newFileTitle: "Create New File",
    enterNameErr: "Please enter a name.",
    savedTag: "Saved",
    matches: "matches",
    linesWord: "Lines",
    defaultFileContent: "Hello WasmOS!",
    inspectorEmpty: "<p><strong>Rust / WebAssembly File Inspector</strong></p><p>Click any file in a File Manager window to fetch its raw bytes from the Docker Linux container and analyze them inside Wasm linear memory.</p>",
  },
};

function t(key) {
  return I18N[currentLang]?.[key] || I18N.tr[key] || key;
}

function applyLanguage() {
  document.documentElement.lang = currentLang;
  document.getElementById("btn-lang").textContent = currentLang === "tr" ? "TR" : "EN";

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (key === "inspectorEmpty" || key === "inspectorIcon" || key === "monitorIcon" || key === "browserIcon" || key === "terminalIcon") {
      el.innerHTML = t(key);
    } else {
      el.textContent = t(key);
    }
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  syncFullscreenLabel();
  updateClock();
  updateWasmStats();
  fileManagers.forEach((fm) => fm.refresh());
}

// ============================================================
// OS Clock, Fullscreen & Control Center
// ============================================================
function updateClock() {
  const now = new Date();
  const locale = currentLang === "tr" ? "tr-TR" : "en-US";
  document.getElementById("os-clock").textContent = now.toLocaleString(locale, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function syncFullscreenLabel() {
  const dockFs = document.getElementById("dock-fullscreen");
  if (dockFs) {
    dockFs.title = document.fullscreenElement ? t("exitFullscreen") : t("fullscreen");
  }
}

function toggleControlCenter(force) {
  const cc = document.getElementById("control-center");
  const show = typeof force === "boolean" ? force : cc.style.display === "none";
  cc.style.display = show ? "flex" : "none";
}

// ============================================================
// Window Manager, Snapping & Tiling
// ============================================================
function focusWindow(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  document.querySelectorAll(".os-window").forEach((w) => w.classList.remove("active-win"));
  topZ += 1;
  win.style.zIndex = topZ;
  win.classList.add("active-win");
  activeWinId = winId;
  if (fileManagers.has(winId)) activeFileMgrId = winId;

  const titleEl = win.querySelector(".win-title");
  document.getElementById("active-app-label").textContent = titleEl ? titleEl.textContent.trim() : "WasmOS";
}

function openWindow(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  win.style.display = "flex";
  focusWindow(winId);
  updateDockState();
  if (winId === "win-terminal") {
    setTimeout(() => document.getElementById("term-input")?.focus(), 20);
  }
  if (winId === "win-monitor") {
    loadDiagnostics();
  }
}

function closeWindow(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  win.style.display = "none";
  win.classList.remove("active-win");
  updateDockState();
}

function toggleMaximize(winId) {
  const win = document.getElementById(winId);
  if (!win) return;
  win.classList.toggle("maximized");
  focusWindow(winId);
}

function updateDockState() {
  document.querySelectorAll(".dock-item[data-dock]").forEach((btn) => {
    const win = document.getElementById(btn.dataset.dock);
    btn.classList.toggle("running", Boolean(win && win.style.display !== "none"));
  });
  const anyFilesOpen = Array.from(fileManagers.keys()).some((id) => {
    const w = document.getElementById(id);
    return w && w.style.display !== "none";
  });
  document.getElementById("dock-new-files").classList.toggle("running", anyFilesOpen);
}

function bindWindowBehaviors(win) {
  win.addEventListener("mousedown", () => focusWindow(win.id));

  const bar = win.querySelector(".win-titlebar");
  if (bar) {
    bar.addEventListener("dblclick", (e) => {
      if (e.target.closest(".win-controls")) return;
      toggleMaximize(win.id);
    });
    bar.addEventListener("mousedown", (e) => {
      if (e.target.closest(".win-controls")) return;
      if (win.classList.contains("maximized")) return;
      focusWindow(win.id);
      const startX = e.clientX;
      const startY = e.clientY;
      const origLeft = win.offsetLeft;
      const origTop = win.offsetTop;

      const onMove = (ev) => {
        win.style.left = `${Math.max(0, origLeft + ev.clientX - startX)}px`;
        win.style.top = `${Math.max(0, origTop + ev.clientY - startY)}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  const resize = win.querySelector(".win-resize");
  if (resize) {
    resize.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      if (win.classList.contains("maximized")) return;
      focusWindow(win.id);
      const startX = e.clientX;
      const startY = e.clientY;
      const origW = win.offsetWidth;
      const origH = win.offsetHeight;

      const onMove = (ev) => {
        win.style.width = `${Math.max(340, origW + ev.clientX - startX)}px`;
        win.style.height = `${Math.max(240, origH + ev.clientY - startY)}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  win.querySelector(".win-close")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeWindow(win.id);
  });
  win.querySelector(".win-min")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeWindow(win.id);
  });
  win.querySelector(".win-max")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMaximize(win.id);
  });
}

function getDesktopBounds() {
  const desktop = document.getElementById("desktop");
  const leftPad = 108; // Leave room for desktop icons
  const bottomPad = 72; // Leave room for floating dock
  const gap = 10;
  return {
    x: leftPad,
    y: 12,
    w: Math.max(400, desktop.clientWidth - leftPad - 14),
    h: Math.max(300, desktop.clientHeight - bottomPad - 12),
    gap,
  };
}

function snapActiveWindow(side) {
  const win = activeWinId ? document.getElementById(activeWinId) : null;
  if (!win || win.style.display === "none") return;
  win.classList.remove("maximized");
  const b = getDesktopBounds();
  const halfW = Math.floor((b.w - b.gap) / 2);
  win.style.top = `${b.y}px`;
  win.style.height = `${b.h}px`;
  win.style.width = `${halfW}px`;
  win.style.left = side === "left" ? `${b.x}px` : `${b.x + halfW + b.gap}px`;
  focusWindow(win.id);
}

function tileAllWindows() {
  const visible = Array.from(document.querySelectorAll(".os-window")).filter(
    (w) => w.style.display !== "none"
  );
  if (visible.length === 0) return;

  const b = getDesktopBounds();
  const count = visible.length;
  const cols = count === 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const cellW = Math.floor((b.w - b.gap * (cols - 1)) / cols);
  const cellH = Math.floor((b.h - b.gap * (rows - 1)) / rows);

  visible.forEach((win, idx) => {
    win.classList.remove("maximized");
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const isLastOdd = idx === count - 1 && count % cols !== 0 && cols === 2;
    const w = isLastOdd ? b.w : cellW;
    win.style.left = `${b.x + col * (cellW + b.gap)}px`;
    win.style.top = `${b.y + row * (cellH + b.gap)}px`;
    win.style.width = `${w}px`;
    win.style.height = `${cellH}px`;
  });
  updateDockState();
}

// ============================================================
// Multi-Window File Manager Factory
// ============================================================
function createFileManagerWindow(initialPath = "/") {
  fileMgrCounter += 1;
  const num = fileMgrCounter;
  const winId = `win-files-${num}`;
  const offset = ((num - 1) % 4) * 28;

  const section = document.createElement("section");
  section.id = winId;
  section.className = "os-window";
  section.style.top = `${36 + offset}px`;
  section.style.left = `${114 + offset}px`;
  section.style.width = "620px";
  section.style.height = "460px";

  section.innerHTML = `
    <div class="win-titlebar">
      <div class="win-controls">
        <button class="win-btn win-close" title="Kapat"></button>
        <button class="win-btn win-min" title="Küçült"></button>
        <button class="win-btn win-max" title="Büyüt"></button>
      </div>
      <div class="win-title"><span class="fm-title-text">${t("filesTitle")} #${num}</span> — <code class="fm-path">${initialPath}</code></div>
      <div class="win-spacer"></div>
    </div>
    <div class="win-toolbar">
      <div class="toolbar-group">
        <button class="btn btn-sm fm-up">⬆ ..</button>
        <button class="btn btn-sm fm-refresh">${t("refresh")}</button>
        <input class="fm-filter" type="text" placeholder="${t("filterPlaceholder")}" />
        <button class="btn btn-sm fm-view-btn" title="List / Grid">⊞</button>
      </div>
      <div class="toolbar-group">
        <button class="btn btn-primary btn-sm fm-mkdir">${t("newFolder")}</button>
        <button class="btn btn-sm fm-touch">${t("newFile")}</button>
        <button class="btn btn-sm fm-upload">${t("uploadBtn")}</button>
        <button class="btn btn-sm fm-nc-btn" title="Norton Commander Dual-Pane">${t("ncModeBtn")}</button>
        <button class="btn btn-sm fm-new-win">${t("newWindowShort")}</button>
      </div>
    </div>
    <div class="files-body">
      <aside class="files-sidebar">
        <div class="sidebar-title">${t("locations")}</div>
        <button class="side-item" data-nav="/">🏠 ./</button>
        <button class="side-item" data-nav="/home">👤 /home</button>
        <button class="side-item" data-nav="/var">📦 /var</button>
        <button class="side-item" data-nav="/etc">⚙ /etc</button>
      </aside>
      <div class="nc-local-pane" style="display:none;">
        <div class="nc-pane-header">
          <span class="nc-local-title nc-pane-path">${t("ncLocalTitle")}</span>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button class="btn btn-sm nc-local-refresh" title="↻">↻</button>
            <button class="btn btn-sm nc-pick-files-btn">${t("ncPickFilesBtn")}</button>
          </div>
        </div>
        <div class="nc-local-list">
          <div class="empty">${t("ncPickHint")}</div>
        </div>
      </div>
      <div class="nc-center-bar" style="display:none;">
        <button class="nc-transfer-btn nc-to-vps" title="Local → VPS (F5)">→</button>
        <button class="nc-transfer-btn nc-to-local" title="VPS → Local">←</button>
      </div>
      <div class="nc-right-pane">
        <div class="nc-pane-header nc-remote-header" style="display:none;">
          <span class="nc-remote-title nc-pane-path">🐧 VPS: ${initialPath}</span>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button class="btn btn-sm nc-remote-up" title="⬆ ..">⬆ ..</button>
            <button class="btn btn-sm nc-remote-refresh" title="↻">↻</button>
          </div>
        </div>
        <div class="table-wrap">
        <table class="file-table">
          <thead>
            <tr>
              <th class="th-name sortable" data-sort="name">${t("colName")} ↕</th>
              <th class="th-size sortable" data-sort="size">${t("colSize")} ↕</th>
              <th class="th-perms sortable" data-sort="mode">${t("colPerms")} ↕</th>
              <th class="th-owner sortable" data-sort="owner">${t("colOwner")} ↕</th>
              <th class="th-act">${t("colAction")}</th>
            </tr>
          </thead>
          <tbody class="fm-tbody">
            <tr><td colspan="5" class="empty">${t("loading")}</td></tr>
          </tbody>
        </table>
        <div class="file-grid" style="display:none;"></div>
      </div>
      </div>
    </div>
    <div class="nc-fn-bar" style="display:none;">
      <button class="nc-fn-btn nc-f5"><strong>F5</strong><span>${t("ncF5Copy")}</span></button>
      <button class="nc-fn-btn nc-f6"><strong>←</strong><span>${t("ncF6Pull")}</span></button>
      <button class="nc-fn-btn nc-f7"><strong>F7</strong><span>${t("ncF7Mkdir")}</span></button>
      <button class="nc-fn-btn nc-f8"><strong>F8</strong><span>${t("ncF8Del")}</span></button>
    </div>
    <div class="files-statusbar">
      <span class="fm-status-left">-</span>
      <span class="fm-status-right"></span>
    </div>
    <input class="fm-file-input" type="file" multiple style="display:none;" />
    <div class="win-resize"></div>
  `;

  document.getElementById("desktop").appendChild(section);
  bindWindowBehaviors(section);

  const state = {
    id: winId,
    num,
    path: initialPath,
    entries: [],
    filter: "",
    viewMode: "list",
    sortBy: "name",
    sortAsc: true,
    selectedName: "",
    selectedRemoteItem: null,
    ncMode: false,
    localFiles: [],
    localBridgeActive: false,
    selectedLocalIdx: -1,
    async loadLocalDownloads() {
      try {
        const res = await fetch("http://127.0.0.1:9091/list");
        if (!res.ok) throw new Error("bridge error");
        const data = await res.json();
        state.localBridgeActive = true;
        state.localFiles = (data.entries || [])
          .filter((e) => !e.isDir)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((e) => ({ name: e.name, size: e.size, fromBridge: true }));
        state.selectedLocalIdx = state.localFiles.length ? 0 : -1;
        section.querySelector(".nc-local-title").textContent = `💻 ${data.dir || "~/Downloads"}`;
        state.renderLocalPane();
      } catch {
        state.localBridgeActive = false;
        state.renderLocalPane();
      }
    },
    async uploadFiles(fileList) {
      if (!fileList || fileList.length === 0) return;
      const existingNames = new Set(state.entries.map((e) => e.name));
      const conflicts = Array.from(fileList).filter((f) => existingNames.has(f.name)).map((f) => f.name);
      if (conflicts.length > 0) {
        const ok = await confirmOverwrite(conflicts.join(", "));
        if (!ok) return;
      }
      const fd = new FormData();
      fd.append("dir", state.path);
      for (const f of fileList) {
        if (f.fromBridge) {
          const r = await fetch(`http://127.0.0.1:9091/file?name=${encodeURIComponent(f.name)}`);
          if (!r.ok) continue;
          const blob = await r.blob();
          fd.append("file", blob, f.name);
        } else {
          fd.append("file", f, f.name);
        }
      }
      const res = await fetch(apiUrl("/api/upload"), { method: "POST", body: fd });
      if (res.ok) {
        const d = await res.json();
        section.querySelector(".fm-status-right").textContent = `✓ ${d.uploaded} ${t("uploadedMsg")}`;
        await state.load(state.path);
      } else {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        section.querySelector(".fm-status-right").textContent = `✗ ${err.error || "Upload failed"}`;
        alert(`Upload error: ${err.error || res.statusText}`);
      }
    },
    async downloadToLocal(item) {
      if (!item || item.isDir) return;
      if (state.localBridgeActive) {
        const exists = state.localFiles.some((f) => f.name === item.name);
        if (exists) {
          const ok = await confirmOverwrite(item.name);
          if (!ok) return;
        }
        const res = await fetch(apiUrl(`/api/file?path=${encodeURIComponent(item.path)}`));
        if (!res.ok) return;
        const blob = await res.blob();
        const saveRes = await fetch(`http://127.0.0.1:9091/save?name=${encodeURIComponent(item.name)}`, {
          method: "POST",
          body: blob,
        });
        if (saveRes.ok) {
          await state.loadLocalDownloads();
          section.querySelector(".fm-status-right").textContent = `✓ 1 ${t("downloadedMsg")}`;
          return;
        }
      }
      const a = document.createElement("a");
      a.href = apiUrl(`/api/file?path=${encodeURIComponent(item.path)}`);
      a.download = item.name;
      a.click();
      section.querySelector(".fm-status-right").textContent = `✓ 1 ${t("downloadedMsg")}`;
    },
    async refreshLocalDirHandle() {
      if (!state.localDirHandle) return;
      const collected = [];
      for await (const entry of state.localDirHandle.values()) {
        if (entry.kind === "file") collected.push(await entry.getFile());
      }
      collected.sort((a, b) => a.name.localeCompare(b.name));
      state.localFiles = collected;
      state.selectedLocalIdx = collected.length ? 0 : -1;
      state.renderLocalPane();
    },
    renderLocalPane() {
      const list = section.querySelector(".nc-local-list");
      list.innerHTML = "";
      if (state.localFiles.length === 0) {
        list.innerHTML = `<div class="empty">${t("ncPickHint")}</div>`;
        return;
      }
      state.localFiles.forEach((f, idx) => {
        const row = document.createElement("div");
        row.className = `nc-local-item ${idx === state.selectedLocalIdx ? "selected-row" : ""}`;
        row.innerHTML = `<span class="nc-local-name" title="${escapeHtml(f.name)}">📄 ${escapeHtml(f.name)}</span><span class="nc-local-size">${formatBytes(f.size)}</span>`;
        row.onclick = () => {
          state.selectedLocalIdx = idx;
          state.renderLocalPane();
        };
        row.ondblclick = () => state.uploadFiles([f]);
        list.appendChild(row);
      });
    },
    async pickLocalFolder() {
      state.localDirHandle = null;
      section.querySelector(".fm-dir-input").click();
    },
    renderEntries() {
      const table = section.querySelector(".file-table");
      const tbody = section.querySelector(".fm-tbody");
      const grid = section.querySelector(".file-grid");
      const statusLeft = section.querySelector(".fm-status-left");
      const statusRight = section.querySelector(".fm-status-right");

      const q = state.filter.toLowerCase();
      const filtered = state.entries.filter((e) => !q || e.name.toLowerCase().includes(q));
      filtered.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        let cmp = 0;
        if (state.sortBy === "size") cmp = a.size - b.size;
        else if (state.sortBy === "mode") cmp = a.modeInt - b.modeInt;
        else if (state.sortBy === "owner") cmp = (a.owner || "").localeCompare(b.owner || "");
        else cmp = a.name.localeCompare(b.name);
        return state.sortAsc ? cmp : -cmp;
      });

      const totalBytes = filtered.reduce((acc, item) => acc + (item.isDir ? 0 : item.size), 0);
      statusLeft.textContent = `${filtered.length} ${t("itemsWord")} • ${t("totalWord")}: ${formatBytes(totalBytes)}`;
      statusRight.textContent = state.selectedName ? `${t("selectedWord")}: ${state.selectedName}` : "";

      if (state.viewMode === "grid") {
        table.style.display = "none";
        grid.style.display = "grid";
        grid.innerHTML = "";
        if (filtered.length === 0) {
          grid.innerHTML = `<div class="empty" style="grid-column:1/-1">${t("emptyFolder")}</div>`;
          return;
        }
        for (const item of filtered) {
          const card = document.createElement("div");
          card.className = "file-card";
          card.innerHTML = `
            <div class="file-card-icon">${item.isDir ? "📁" : "📄"}</div>
            <div class="file-card-name">${escapeHtml(item.name)}</div>
            <div class="file-card-meta">${item.isDir ? item.modeOctal : formatBytes(item.size)}</div>
          `;
          card.onclick = () => {
            grid.querySelectorAll(".file-card").forEach((c) => c.classList.remove("selected-row"));
            card.classList.add("selected-row");
            state.selectedName = item.name;
            statusRight.textContent = `${t("selectedWord")}: ${item.name}`;
          };
          card.ondblclick = () => {
            if (item.isDir) state.load(item.path);
            else inspectFile(item.path);
          };
          card.oncontextmenu = (e) => {
            e.preventDefault();
            e.stopPropagation();
            card.click();
            openItemContextMenu(e.clientX, e.clientY, winId, state, item);
          };
          grid.appendChild(card);
        }
        return;
      }

      grid.style.display = "none";
      table.style.display = "table";
      if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="empty">${t("emptyFolder")}</td></tr>`;
        return;
      }

      tbody.innerHTML = "";
      for (const item of filtered) {
        const tr = document.createElement("tr");

        const tdName = document.createElement("td");
        const span = document.createElement("span");
        span.className = `file-name ${item.isDir ? "dir" : ""}`;
        span.textContent = `${item.isDir ? "📁" : "📄"} ${item.name}`;
        tdName.appendChild(span);

        tr.onclick = () => {
          tbody.querySelectorAll("tr").forEach((r) => r.classList.remove("selected-row"));
          tr.classList.add("selected-row");
          state.selectedName = item.name;
          state.selectedRemoteItem = item;
          statusRight.textContent = `${t("selectedWord")}: ${item.name}`;
        };
        tr.ondblclick = () => {
          if (item.isDir) state.load(item.path);
          else inspectFile(item.path);
        };
        tr.oncontextmenu = (e) => {
          e.preventDefault();
          e.stopPropagation();
          tr.click();
          openItemContextMenu(e.clientX, e.clientY, winId, state, item);
        };

        const tdSize = document.createElement("td");
        tdSize.textContent = item.isDir ? "-" : formatBytes(item.size);

        const tdPerm = document.createElement("td");
        tdPerm.innerHTML = `<span class="perm-badge">${item.modeOctal.slice(-3)}</span>`;

        const tdOwner = document.createElement("td");
        tdOwner.innerHTML = `<span class="perm-badge" style="color:${item.owner === currentUser ? "#3fb950" : item.owner === "root" ? "#f85149" : "#8b949e"}">${escapeHtml(item.owner || "-")}</span>`;

        const tdAct = document.createElement("td");
        tdAct.style.display = "flex";
        tdAct.style.gap = "4px";

        const btnChmod = document.createElement("button");
        btnChmod.className = "btn btn-sm";
        btnChmod.textContent = "chmod";
        btnChmod.onclick = (e) => {
          e.stopPropagation();
          activeFileMgrId = winId;
          openChmodModal(item.path, item.modeInt);
        };

        const btnRename = document.createElement("button");
        btnRename.className = "btn btn-sm";
        btnRename.textContent = t("renameBtn");
        btnRename.onclick = (e) => {
          e.stopPropagation();
          activeFileMgrId = winId;
          openRenameModal(item.path, item.name);
        };

        if (!item.isDir) {
          const btnDl = document.createElement("a");
          btnDl.className = "btn btn-sm";
          btnDl.textContent = "⬇";
          btnDl.href = apiUrl(`/api/file?path=${encodeURIComponent(item.path)}`);
          btnDl.download = item.name;
          btnDl.onclick = (e) => e.stopPropagation();
          tdAct.appendChild(btnDl);
        }

        const btnDel = document.createElement("button");
        btnDel.className = "btn btn-sm btn-danger";
        btnDel.textContent = t("deleteBtn");
        btnDel.onclick = (e) => {
          e.stopPropagation();
          activeFileMgrId = winId;
          deleteEntry(item.path, item.name);
        };

        tdAct.append(btnChmod, btnRename, btnDel);
        tr.append(tdName, tdSize, tdPerm, tdOwner, tdAct);
        tbody.appendChild(tr);
      }
    },
    async load(path) {
      state.path = path || "/";
      state.selectedName = "";
      section.querySelector(".fm-path").textContent = state.path;
      section.querySelector(".nc-remote-title").textContent = `🐧 ${currentUser}@${currentHostname}: ${state.path}`;
      const tbody = section.querySelector(".fm-tbody");
      tbody.innerHTML = `<tr><td colspan="5" class="empty">${t("loading")}</td></tr>`;

      const res = await fetch(apiUrl(`/api/list?path=${encodeURIComponent(state.path)}`));
      const data = await res.json();
      if (!res.ok) {
        tbody.innerHTML = `<tr><td colspan="4" class="empty">${data.error}</td></tr>`;
        return;
      }
      state.entries = data.entries || [];
      state.renderEntries();
    },
    refresh() {
      section.querySelector(".fm-title-text").textContent = `${t("filesTitle")} #${state.num}`;
      section.querySelector(".fm-refresh").textContent = t("refresh");
      section.querySelector(".fm-filter").placeholder = t("filterPlaceholder");
      section.querySelector(".fm-mkdir").textContent = t("newFolder");
      section.querySelector(".fm-touch").textContent = t("newFile");
      section.querySelector(".fm-new-win").textContent = t("newWindowShort");
      section.querySelector(".sidebar-title").textContent = t("locations");
      section.querySelector(".th-name").textContent = `${t("colName")} ↕`;
      section.querySelector(".th-size").textContent = `${t("colSize")} ↕`;
      section.querySelector(".th-perms").textContent = `${t("colPerms")} ↕`;
      section.querySelector(".th-owner").textContent = `${t("colOwner")} ↕`;
      section.querySelector(".th-act").textContent = t("colAction");
      state.load(state.path);
    },
  };

  fileManagers.set(winId, state);

  section.querySelector(".fm-up").onclick = () => {
    if (state.path === "/") return;
    const parts = state.path.split("/").filter(Boolean);
    parts.pop();
    state.load("/" + parts.join("/"));
  };
  section.querySelector(".fm-refresh").onclick = () => state.load(state.path);
  section.querySelector(".fm-filter").oninput = (e) => {
    state.filter = e.target.value;
    state.renderEntries();
  };
  section.querySelector(".fm-view-btn").onclick = (e) => {
    state.viewMode = state.viewMode === "list" ? "grid" : "list";
    e.target.textContent = state.viewMode === "list" ? "⊞" : "☰";
    state.renderEntries();
  };
  section.querySelectorAll(".sortable").forEach((th) => {
    th.onclick = () => {
      const key = th.dataset.sort;
      if (state.sortBy === key) state.sortAsc = !state.sortAsc;
      else { state.sortBy = key; state.sortAsc = true; }
      state.renderEntries();
    };
  });
  section.querySelector(".fm-mkdir").onclick = () => {
    activeFileMgrId = winId;
    openCreateModal("folder");
  };
  section.querySelector(".fm-touch").onclick = () => {
    activeFileMgrId = winId;
    openCreateModal("file");
  };
  section.querySelector(".fm-upload").onclick = () => {
    activeFileMgrId = winId;
    section.querySelector(".fm-file-input").click();
  };
  section.querySelector(".fm-file-input").onchange = (e) => {
    const files = Array.from(e.target.files || []);
    if (state.ncMode && files.length) {
      state.localFiles = files;
      state.selectedLocalIdx = 0;
      state.renderLocalPane();
    } else if (files.length) {
      state.uploadFiles(files);
    }
    e.target.value = "";
  };
  section.querySelector(".fm-nc-btn").onclick = () => {
    state.ncMode = !state.ncMode;
    section.querySelector(".files-sidebar").style.display = state.ncMode ? "none" : "flex";
    section.querySelector(".nc-local-pane").style.display = state.ncMode ? "flex" : "none";
    section.querySelector(".nc-center-bar").style.display = state.ncMode ? "flex" : "none";
    section.querySelector(".nc-remote-header").style.display = state.ncMode ? "flex" : "none";
    section.querySelector(".nc-fn-bar").style.display = state.ncMode ? "flex" : "none";
    if (state.ncMode && section.offsetWidth < 780) section.style.width = "820px";
    if (state.ncMode) state.loadLocalDownloads();
  };
  section.querySelector(".nc-local-refresh").onclick = () => state.loadLocalDownloads();
  section.querySelector(".nc-remote-refresh").onclick = () => state.load(state.path);
  section.querySelector(".nc-remote-up").onclick = () => section.querySelector(".fm-up").click();
  section.querySelector(".nc-pick-files-btn").onclick = () => section.querySelector(".fm-file-input").click();
  const localPane = section.querySelector(".nc-local-pane");
  localPane.addEventListener("dragover", (e) => { e.preventDefault(); localPane.classList.add("drag-over"); });
  localPane.addEventListener("dragleave", () => localPane.classList.remove("drag-over"));
  localPane.addEventListener("drop", (e) => {
    e.preventDefault();
    localPane.classList.remove("drag-over");
    if (e.dataTransfer?.files?.length) {
      state.localFiles = Array.from(e.dataTransfer.files);
      state.selectedLocalIdx = 0;
      state.renderLocalPane();
    }
  });
  const pushSelectedToVps = () => {
    const f = state.localFiles[state.selectedLocalIdx];
    if (f && !f.downloadedOnly) state.uploadFiles([f]);
  };
  const pullSelectedToLocal = () => {
    if (state.selectedRemoteItem && !state.selectedRemoteItem.isDir) {
      state.downloadToLocal(state.selectedRemoteItem);
    }
  };
  section.querySelector(".nc-to-vps").onclick = pushSelectedToVps;
  section.querySelector(".nc-to-local").onclick = pullSelectedToLocal;
  section.querySelector(".nc-f5").onclick = pushSelectedToVps;
  section.querySelector(".nc-f6").onclick = pullSelectedToLocal;
  section.querySelector(".nc-f7").onclick = () => {
    activeFileMgrId = winId;
    openCreateModal("folder");
  };
  section.querySelector(".nc-f8").onclick = () => {
    if (state.selectedRemoteItem) {
      activeFileMgrId = winId;
      deleteEntry(state.selectedRemoteItem.path, state.selectedRemoteItem.name);
    }
  };
  section.tabIndex = 0;
  section.addEventListener("keydown", (e) => {
    if (!state.ncMode) return;
    if (e.key === "F5") {
      e.preventDefault();
      const f = state.localFiles[state.selectedLocalIdx];
      if (f) state.uploadFiles([f]);
    } else if (e.key === "F7") {
      e.preventDefault();
      activeFileMgrId = winId;
      openCreateModal("folder");
    } else if (e.key === "F8" && state.selectedRemoteItem) {
      e.preventDefault();
      activeFileMgrId = winId;
      deleteEntry(state.selectedRemoteItem.path, state.selectedRemoteItem.name);
    }
  });
  const tableWrap = section.querySelector(".table-wrap");
  tableWrap.addEventListener("dragover", (e) => {
    e.preventDefault();
    tableWrap.classList.add("drag-over");
  });
  tableWrap.addEventListener("dragleave", () => tableWrap.classList.remove("drag-over"));
  tableWrap.addEventListener("drop", (e) => {
    e.preventDefault();
    tableWrap.classList.remove("drag-over");
    if (e.dataTransfer?.files?.length) state.uploadFiles(Array.from(e.dataTransfer.files));
  });
  section.querySelector(".fm-new-win").onclick = () => createFileManagerWindow(state.path);
  section.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.onclick = () => state.load(btn.dataset.nav);
  });
  section.querySelector(".table-wrap").oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(e.clientX, e.clientY, [
      { label: `📁 ${t("newFolder")}`, action: () => { activeFileMgrId = winId; openCreateModal("folder"); } },
      { label: `📄 ${t("newFile")}`, action: () => { activeFileMgrId = winId; openCreateModal("file"); } },
      { sep: true },
      { label: t("refresh"), action: () => state.load(state.path) },
    ]);
  };

  openWindow(winId);
  state.load(initialPath);
  return state;
}

function refreshAllFileManagers() {
  fileManagers.forEach((fm) => fm.load(fm.path));
}

// ============================================================
// Wasm Loader & Linear Memory Helpers
// ============================================================
async function initWasm() {
  const pill = document.getElementById("wasm-pill");
  try {
    const res = await fetch("engine.wasm");
    const { instance } = await WebAssembly.instantiateStreaming(res, {});
    wasm = instance.exports;
    updateWasmStats();
  } catch (err) {
    pill.textContent = err.message;
  }
}

function updateWasmStats() {
  if (!wasm) return;
  const bytes = wasm.memory.buffer.byteLength;
  const pages = bytes / 65536;
  const kb = Math.round(bytes / 1024);
  document.getElementById("wasm-pill").textContent = `engine.wasm • ${pages} pages (${kb} KB)`;
  document.getElementById("hud-wasm").textContent = `${pages} pages (${kb} KB)`;
  document.getElementById("mon-wasm-details").innerHTML =
    `engine.wasm • <strong>${pages} pages (${kb} KB)</strong><br>` +
    `SHA-256, Hex Dump, Magic-Byte, Search, Chmod`;
}

function readWasmOutput() {
  const ptr = wasm.get_output_ptr();
  const len = wasm.get_output_len();
  return decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len));
}

function withWasmBytes(bytes, fn) {
  const ptr = wasm.alloc(bytes.length || 1);
  if (bytes.length > 0) {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  }
  try {
    return fn(ptr, bytes.length);
  } finally {
    wasm.dealloc(ptr, bytes.length || 1);
  }
}

async function loadSysInfo() {
  const pill = document.getElementById("sysinfo-pill");
  const mon = document.getElementById("mon-linux-details");
  try {
    const res = await fetch(apiUrl("/api/sysinfo"));
    const info = await res.json();
    currentUser = info.user || "user";
    currentHostname = info.hostname || "linux";
    const acc = getActiveAccount();
    pill.textContent = `${info.distro} (${info.arch}) • ${currentUser}@${currentHostname}`;
    document.getElementById("topbar-user").textContent = `${acc.name} (${currentUser})`;
    document.getElementById("hud-os").textContent = `${info.distro} (${info.arch})`;
    document.getElementById("hud-host").textContent = `${currentUser}@${currentHostname}`;
    mon.innerHTML =
      `OS: <strong>${info.distro}</strong> (${info.os}/${info.arch})<br>` +
      `User/Host: <strong>${currentUser}@${currentHostname}</strong> • Root: <strong>${info.root}</strong>`;
  } catch {
    pill.textContent = "Offline";
    mon.textContent = "Offline";
  }
}

async function loadLiveMetrics() {
  try {
    const res = await fetch(apiUrl("/api/metrics"));
    if (!res.ok) return;
    const m = await res.json();

    const cpuTxt = `${m.cpuPercent.toFixed(1)}% (${m.cpuCores}c)`;
    const ramTxt = `${Math.round(m.memUsedMB)} / ${Math.round(m.memTotalMB)} MB (${m.memPercent.toFixed(0)}%)`;
    const diskTxt = `${m.diskUsedGB.toFixed(1)} / ${m.diskTotalGB.toFixed(1)} GB (${m.diskPercent.toFixed(0)}%)`;

    const cpuW = `${Math.min(100, Math.max(2, m.cpuPercent)).toFixed(1)}%`;
    const ramW = `${Math.min(100, m.memPercent).toFixed(1)}%`;
    const diskW = `${Math.min(100, m.diskPercent).toFixed(1)}%`;

    document.getElementById("hud-cpu").textContent = cpuTxt;
    document.getElementById("hud-ram").textContent = ramTxt;
    document.getElementById("hud-disk").textContent = diskTxt;
    document.getElementById("hud-cpu-bar").style.width = cpuW;
    document.getElementById("hud-ram-bar").style.width = ramW;
    document.getElementById("hud-disk-bar").style.width = diskW;

    document.getElementById("mon-cpu").textContent = `${cpuTxt} • load ${m.loadAvg}`;
    document.getElementById("mon-ram").textContent = ramTxt;
    document.getElementById("mon-disk").textContent = diskTxt;
    document.getElementById("mon-cpu-bar").style.width = cpuW;
    document.getElementById("mon-ram-bar").style.width = ramW;
    document.getElementById("mon-disk-bar").style.width = diskW;
  } catch {}
}

async function loadDiagnostics() {
  try {
    const res = await fetch(apiUrl("/api/diagnostics"));
    if (!res.ok) return;
    const d = await res.json();

    document.getElementById("diag-procs").textContent = d.processes || "-";
    document.getElementById("diag-services").textContent = d.services || "systemd yok / erişilemedi";
    document.getElementById("diag-docker").textContent = d.docker || "Docker yok / erişilemedi";
    document.getElementById("diag-disk").textContent = `${d.diskDF || ""}\n\n${d.inodeDF || ""}`.trim();

    const sshd = d.sshd || {};
    document.getElementById("diag-ssh").innerHTML =
      `SSH Port: <strong>${escapeHtml(sshd.port || "22")}</strong> • ` +
      `PermitRootLogin: <strong>${escapeHtml(sshd.permitRoot || "-")}</strong> • ` +
      `PasswordAuth: <strong>${escapeHtml(sshd.passwordAuth || "-")}</strong><br>` +
      `Active Sessions (<code>who</code>): <strong>${escapeHtml(d.who || "yok")}</strong>`;

    const portsEl = document.getElementById("diag-ports");
    portsEl.innerHTML = "";
    for (const p of d.ports || []) {
      const isPublic = p.addr === "0.0.0.0" || p.addr === "::";
      const badge = document.createElement("span");
      badge.className = `port-badge ${isPublic ? "pub" : "loc"}`;
      badge.textContent = `${p.addr}:${p.port} (${isPublic ? "PUBLIC" : "LOCAL"})`;
      portsEl.appendChild(badge);
    }
  } catch {}
}

function setMonTab(tab) {
  document.querySelectorAll("[data-montab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.montab === tab);
  });
  ["overview", "procs", "docker", "security"].forEach((name) => {
    document.getElementById(`mon-pane-${name}`).style.display = name === tab ? "flex" : "none";
  });
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ============================================================
// File Inspection & Editing via Rust/Wasm
// ============================================================
async function inspectFile(path) {
  if (!wasm) return;
  const res = await fetch(apiUrl(`/api/file?path=${encodeURIComponent(path)}`));
  if (!res.ok) return;
  const buf = await res.arrayBuffer();
  currentFileBytes = new Uint8Array(buf);
  currentFilePath = path;
  const ext = (path.split(".").pop() || "TXT").toUpperCase();
  document.getElementById("editor-lang-badge").textContent = ext;
  document.getElementById("editor-dirty-state").textContent = "";
  document.getElementById("file-editor").dataset.loadedFor = "";

  openWindow("win-inspector");
  document.getElementById("inspector-empty").style.display = "none";
  document.getElementById("inspector-body").style.display = "flex";
  document.getElementById("inspector-toolbar").style.display = "flex";
  document.getElementById("inspector-title").textContent = `${path.split("/").pop()} — ${t("inspectorTitle")}`;
  document.getElementById("inspector-subtitle").textContent = path;
  document.getElementById("wasm-search-input").value = "";
  document.getElementById("wasm-search-result").textContent = "";

  const t0 = performance.now();
  const analysisJson = withWasmBytes(currentFileBytes, (ptr, len) => {
    wasm.analyze_file(ptr, len);
    return readWasmOutput();
  });
  const elapsed = (performance.now() - t0).toFixed(2);
  const meta = JSON.parse(analysisJson);
  updateWasmStats();

  document.getElementById("meta-kind").textContent = meta.kind;
  document.getElementById("meta-stats").textContent = `${meta.size} B • ${meta.lines} L • ${meta.words} W`;
  document.getElementById("meta-time").textContent = `${elapsed} ms`;
  document.getElementById("meta-sha").textContent = meta.sha256;

  setTab(meta.isUtf8 ? "text" : "hex");
}

function setTab(tab) {
  currentTab = tab;
  document.querySelectorAll(".tab").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tab);
  });
  renderFileView();
}

function updateEditorGutterAndCursor() {
  const editor = document.getElementById("file-editor");
  const gutter = document.getElementById("editor-gutter");
  const val = editor.value;
  const lineCount = val.split("\n").length;
  let nums = "";
  for (let i = 1; i <= lineCount; i++) nums += `${i}\n`;
  gutter.textContent = nums;
  gutter.scrollTop = editor.scrollTop;

  const before = val.slice(0, editor.selectionStart || 0);
  const lines = before.split("\n");
  document.getElementById("editor-cursor").textContent = `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;

  const orig = decoder.decode(currentFileBytes || new Uint8Array());
  const dirty = val !== orig;
  document.getElementById("editor-dirty-state").textContent = dirty ? t("unsavedTag") : "";
  document.getElementById("editor-dirty-state").style.color = dirty ? "#d29922" : "#3fb950";
}

function renderDiffView() {
  const diffEl = document.getElementById("diff-viewer");
  const origBytes = currentFileBytes || new Uint8Array();
  const curBytes = encoder.encode(document.getElementById("file-editor").value);

  const p1 = wasm.alloc(origBytes.length || 1);
  const p2 = wasm.alloc(curBytes.length || 1);
  if (origBytes.length) new Uint8Array(wasm.memory.buffer, p1, origBytes.length).set(origBytes);
  if (curBytes.length) new Uint8Array(wasm.memory.buffer, p2, curBytes.length).set(curBytes);

  const t0 = performance.now();
  wasm.compute_diff(p1, origBytes.length, p2, curBytes.length);
  const diffText = readWasmOutput();
  const elapsed = (performance.now() - t0).toFixed(2);
  wasm.dealloc(p1, origBytes.length || 1);
  wasm.dealloc(p2, curBytes.length || 1);

  document.getElementById("meta-time").textContent = `${elapsed} ms (Diff)`;
  diffEl.innerHTML = "";
  for (const line of diffText.split("\n")) {
    if (!line) continue;
    const div = document.createElement("div");
    div.className = `diff-line ${line.startsWith("+ ") ? "diff-add" : line.startsWith("- ") ? "diff-del" : "diff-ctx"}`;
    div.textContent = line;
    diffEl.appendChild(div);
  }
}

function renderFileView() {
  if (!currentFileBytes || !wasm) return;
  const viewer = document.getElementById("file-viewer");
  const editorWrap = document.getElementById("editor-wrap");
  const editor = document.getElementById("file-editor");
  const diffEl = document.getElementById("diff-viewer");
  const saveBtn = document.getElementById("btn-save-file");
  const fmtBtn = document.getElementById("btn-format-json");
  const replaceInput = document.getElementById("wasm-replace-input");
  const replaceBtn = document.getElementById("btn-replace-all");

  viewer.style.display = "none";
  editorWrap.style.display = "none";
  diffEl.style.display = "none";
  saveBtn.style.display = "none";
  fmtBtn.style.display = "none";
  replaceInput.style.display = "none";
  replaceBtn.style.display = "none";

  if (currentTab === "edit") {
    editorWrap.style.display = "flex";
    saveBtn.style.display = "inline-block";
    replaceInput.style.display = "inline-block";
    replaceBtn.style.display = "inline-block";
    if ((currentFilePath || "").toLowerCase().endsWith(".json")) {
      fmtBtn.style.display = "inline-block";
    }
    if (!editor.dataset.loadedFor || editor.dataset.loadedFor !== currentFilePath) {
      editor.value = decoder.decode(currentFileBytes);
      editor.dataset.loadedFor = currentFilePath;
    }
    updateEditorGutterAndCursor();
    return;
  }

  if (currentTab === "diff") {
    diffEl.style.display = "block";
    saveBtn.style.display = "inline-block";
    renderDiffView();
    return;
  }

  viewer.style.display = "block";
  if (currentTab === "text") {
    viewer.textContent = decoder.decode(currentFileBytes);
  } else {
    const t0 = performance.now();
    const hex = withWasmBytes(currentFileBytes, (ptr, len) => {
      wasm.generate_hex_dump(ptr, len, 16384);
      return readWasmOutput();
    });
    const elapsed = (performance.now() - t0).toFixed(2);
    document.getElementById("meta-time").textContent = `${elapsed} ms (Hex)`;
    viewer.textContent = hex;
  }
}

async function saveCurrentFile() {
  if (!currentFilePath) return;
  const content = document.getElementById("file-editor").value;
  const res = await fetch(apiUrl("/api/touch"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: currentFilePath, content }),
  });
  if (!res.ok) return;
  currentFileBytes = encoder.encode(content);
  const t0 = performance.now();
  const analysisJson = withWasmBytes(currentFileBytes, (ptr, len) => {
    wasm.analyze_file(ptr, len);
    return readWasmOutput();
  });
  const elapsed = (performance.now() - t0).toFixed(2);
  const meta = JSON.parse(analysisJson);
  document.getElementById("meta-kind").textContent = meta.kind;
  document.getElementById("meta-stats").textContent = `${meta.size} B • ${meta.lines} L • ${meta.words} W`;
  document.getElementById("meta-time").textContent = `${elapsed} ms (${t("savedTag")})`;
  document.getElementById("meta-sha").textContent = meta.sha256;
  document.getElementById("editor-dirty-state").textContent = `✓ ${t("savedTag")}`;
  document.getElementById("editor-dirty-state").style.color = "#3fb950";
  refreshAllFileManagers();
}

function runWasmSearch(query) {
  const outEl = document.getElementById("wasm-search-result");
  if (!query || !currentFileBytes || !wasm) {
    outEl.textContent = "";
    return;
  }
  const needle = encoder.encode(query);
  const t0 = performance.now();

  const hayPtr = wasm.alloc(currentFileBytes.length || 1);
  const needlePtr = wasm.alloc(needle.length || 1);
  new Uint8Array(wasm.memory.buffer, hayPtr, currentFileBytes.length).set(currentFileBytes);
  new Uint8Array(wasm.memory.buffer, needlePtr, needle.length).set(needle);

  wasm.search_text(hayPtr, currentFileBytes.length, needlePtr, needle.length);
  const result = JSON.parse(readWasmOutput());

  wasm.dealloc(hayPtr, currentFileBytes.length || 1);
  wasm.dealloc(needlePtr, needle.length || 1);

  const elapsed = (performance.now() - t0).toFixed(2);
  outEl.textContent =
    result.count === 0
      ? `0 ${t("matches")} (${elapsed} ms)`
      : `${result.count} ${t("matches")} • ${t("linesWord")}: ${result.lines.join(", ")} (${elapsed} ms)`;
}

function runWasmBenchmark() {
  if (!wasm) return;
  const out = document.getElementById("bench-result");
  const data = new Uint8Array(1024 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i & 0xff;

  const t0 = performance.now();
  const sha = withWasmBytes(data, (ptr, len) => {
    wasm.compute_sha256(ptr, len);
    return readWasmOutput();
  });
  const elapsed = (performance.now() - t0).toFixed(2);
  updateWasmStats();
  out.textContent = `1 MB SHA-256: ${elapsed} ms (${sha.slice(0, 12)}...)`;
}

// ============================================================
// OS Modals (Create, Delete, Chmod)
// ============================================================
let createMode = "file";
let pendingDeletePath = null;
let pendingRenamePath = null;

function openRenameModal(path, name) {
  pendingRenamePath = path;
  document.getElementById("rename-old-name").textContent = name;
  const input = document.getElementById("rename-new-input");
  input.value = name;
  document.getElementById("rename-error").textContent = "";
  document.getElementById("rename-modal").style.display = "flex";
  setTimeout(() => { input.focus(); input.select(); }, 20);
}

async function submitRenameModal() {
  const newName = document.getElementById("rename-new-input").value.trim();
  const errEl = document.getElementById("rename-error");
  if (!newName || newName.includes("/")) {
    errEl.textContent = t("enterNameErr");
    return;
  }
  const parent = pendingRenamePath.substring(0, pendingRenamePath.lastIndexOf("/")) || "";
  const newPath = `${parent}/${newName}`;
  const res = await fetch(apiUrl("/api/rename"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ oldPath: pendingRenamePath, newPath }),
  });
  if (!res.ok) {
    errEl.textContent = (await res.json()).error || "Error";
    return;
  }
  document.getElementById("rename-modal").style.display = "none";
  pendingRenamePath = null;
  refreshAllFileManagers();
}

function openCreateModal(mode) {
  createMode = mode;
  const fm = fileManagers.get(activeFileMgrId);
  const basePath = fm ? fm.path : "/";
  document.getElementById("create-modal-title").textContent =
    mode === "folder" ? t("newFolderTitle") : t("newFileTitle");
  document.getElementById("create-modal-path").textContent = basePath;
  const nameInput = document.getElementById("create-name-input");
  const contentInput = document.getElementById("create-content-input");
  nameInput.value = "";
  nameInput.placeholder = mode === "folder" ? "new-folder" : "notes.txt";
  contentInput.value = mode === "file" ? t("defaultFileContent") : "";
  document.getElementById("create-content-wrap").style.display = mode === "file" ? "block" : "none";
  document.getElementById("create-error").textContent = "";
  document.getElementById("create-modal").style.display = "flex";
  setTimeout(() => nameInput.focus(), 20);
}

async function submitCreateModal() {
  const name = document.getElementById("create-name-input").value.trim();
  const errEl = document.getElementById("create-error");
  if (!name) {
    errEl.textContent = t("enterNameErr");
    return;
  }
  const fm = fileManagers.get(activeFileMgrId);
  const basePath = fm ? fm.path : "/";
  const fullPath = basePath === "/" ? `/${name}` : `${basePath}/${name}`;
  const endpoint = createMode === "folder" ? "/api/mkdir" : "/api/touch";
  const payload =
    createMode === "folder"
      ? { path: fullPath }
      : { path: fullPath, content: document.getElementById("create-content-input").value };

  const res = await fetch(apiUrl(endpoint), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    errEl.textContent = (await res.json()).error || "Error";
    return;
  }
  document.getElementById("create-modal").style.display = "none";
  refreshAllFileManagers();
  if (createMode === "file") inspectFile(fullPath);
}

function deleteEntry(path, name) {
  pendingDeletePath = path;
  document.getElementById("delete-target-name").textContent = name;
  document.getElementById("delete-modal").style.display = "flex";
}

async function confirmDelete() {
  if (!pendingDeletePath) return;
  await fetch(apiUrl("/api/delete"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: pendingDeletePath }),
  });
  document.getElementById("delete-modal").style.display = "none";
  pendingDeletePath = null;
  refreshAllFileManagers();
}

function openChmodModal(path, modeInt) {
  chmodTargetPath = path;
  document.getElementById("chmod-target").textContent = path;
  document.querySelectorAll(".chmod-grid input[type=checkbox]").forEach((cb) => {
    const bit = Number(cb.dataset.bit);
    cb.checked = (modeInt & bit) !== 0;
  });
  updateChmodPreview();
  document.getElementById("chmod-modal").style.display = "flex";
}

function updateChmodPreview() {
  let mode = 0;
  document.querySelectorAll(".chmod-grid input[type=checkbox]").forEach((cb) => {
    if (cb.checked) mode |= Number(cb.dataset.bit);
  });
  if (wasm) {
    wasm.describe_mode(mode);
    const info = JSON.parse(readWasmOutput());
    document.getElementById("chmod-octal").textContent = info.octal;
    document.getElementById("chmod-symbolic").textContent = info.symbolic;
    document.getElementById("chmod-warning").textContent = info.warning;
  }
}

async function applyChmod() {
  const mode = document.getElementById("chmod-octal").textContent;
  await fetch(apiUrl("/api/chmod"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: chmodTargetPath, mode }),
  });
  document.getElementById("chmod-modal").style.display = "none";
  refreshAllFileManagers();
}

// ============================================================
// Internal Browser (Localhost Reverse Proxy)
// ============================================================
function navigateInternalBrowser(rawInput) {
  const input = (rawInput ?? document.getElementById("br-url").value).trim();
  const alertEl = document.getElementById("br-security-alert");
  alertEl.style.display = "none";
  if (!input) return;

  // Strictly allow only localhost:<port>[/path], 127.0.0.1:<port>[/path], or <port>[/path]
  const match = input.match(/^(?:https?:\/\/)?(?:(?:localhost|127\.0\.0\.1):)?(\d{1,5})(\/[^\s]*)?$/i);
  if (!match) {
    alertEl.textContent = t("externalBlocked");
    alertEl.style.display = "block";
    return;
  }
  const port = Number(match[1]);
  if (port < 1 || port > 65535 || port === 8080 || port === 22) {
    alertEl.textContent = t("restrictedPort");
    alertEl.style.display = "block";
    return;
  }
  const subPath = match[2] || "/";
  document.getElementById("br-url").value = `localhost:${port}${subPath}`;
  document.getElementById("br-frame").src = apiUrl(`/proxy/${port}${subPath}`);
}

async function loadListeningPorts() {
  const list = document.getElementById("br-ports-list");
  try {
    const res = await fetch(apiUrl("/api/ports"));
    const data = await res.json();
    list.innerHTML = "";
    const portNums = [];
    for (const p of data.ports || []) {
      portNums.push(p.port);
      if (p.port === 8080) continue; // Skip WasmOS own port
      const btn = document.createElement("button");
      btn.className = "port-chip";
      btn.textContent = `● :${p.port} (${p.addr})`;
      btn.onclick = () => navigateInternalBrowser(`localhost:${p.port}/`);
      list.appendChild(btn);
    }
    document.getElementById("hud-ports").textContent = portNums.length ? portNums.join(", ") : "-";
    if (list.children.length === 0) {
      list.innerHTML = `<span style="color:var(--muted)">—</span>`;
    }
  } catch {
    list.innerHTML = "";
  }
}

async function startDemo8000() {
  await fetch(apiUrl("/api/demo-service"), { method: "POST" });
  await loadListeningPorts();
  navigateInternalBrowser("localhost:8000/");
}

// ============================================================
// iTerm2 / Oh My Zsh Terminal
// ============================================================
let termCwd = userProfile.session.terminal.cwd || "/";
const termHistory = Array.isArray(userProfile.session.terminal.history) ? [...userProfile.session.terminal.history] : [];
let termHistIdx = -1;

function renderTermPrompt(ok = true) {
  const dirName = termCwd === "/" ? "/workspace" : `/workspace${termCwd}`;
  document.getElementById("term-prompt").innerHTML =
    `<span class="omz-arrow ${ok ? "ok" : "err"}">➜</span> <span class="omz-dir">${dirName}</span>`;
}

function appendTermEntry(html) {
  const out = document.getElementById("term-output");
  const div = document.createElement("div");
  div.className = "term-entry";
  div.innerHTML = html;
  out.appendChild(div);
  out.scrollTop = out.scrollHeight;
}

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function runTermCommand(rawCmd) {
  const cmd = rawCmd.trim();
  if (!cmd) return;
  termHistory.unshift(cmd);
  if (termHistory.length > 50) termHistory.pop();
  termHistIdx = -1;

  if (cmd === "clear") {
    document.getElementById("term-output").innerHTML = "";
    return;
  }

  const promptSnap = document.getElementById("term-prompt").innerHTML;
  appendTermEntry(`${promptSnap} ${escapeHtml(cmd)}`);

  const res = await fetch(apiUrl("/api/term/exec"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: termCwd, command: cmd }),
  });
  const data = await res.json();
  termCwd = data.cwd || termCwd;

  if (data.stdout) appendTermEntry(escapeHtml(data.stdout));
  if (data.stderr) appendTermEntry(`<span class="term-err">${escapeHtml(data.stderr)}</span>`);
  renderTermPrompt(data.exitCode === 0);
  userProfile.session.terminal = { cwd: termCwd, history: termHistory.slice(0, 50) };
  saveProfile();
  refreshAllFileManagers();
}

async function autocompleteTerm() {
  const input = document.getElementById("term-input");
  const val = input.value;
  const parts = val.split(/\s+/);
  const last = parts[parts.length - 1] || "";
  const res = await fetch(apiUrl("/api/term/complete"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: termCwd, prefix: last }),
  });
  const data = await res.json();
  const matches = data.matches || [];
  if (matches.length === 1) {
    parts[parts.length - 1] = matches[0];
    input.value = parts.join(" ");
  } else if (matches.length > 1) {
    appendTermEntry(`<span style="color:#7dcfff">${escapeHtml(matches.join("   "))}</span>`);
  }
}

// ============================================================
// Right-Click Context Menu
// ============================================================
function hideContextMenu() {
  document.getElementById("context-menu").style.display = "none";
}

function showContextMenu(x, y, items) {
  const menu = document.getElementById("context-menu");
  menu.innerHTML = "";
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "ctx-sep";
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.className = `ctx-item ${item.danger ? "danger" : ""}`;
    btn.textContent = item.label;
    btn.onclick = () => {
      hideContextMenu();
      item.action();
    };
    menu.appendChild(btn);
  }
  menu.style.display = "flex";
  const mw = menu.offsetWidth || 190;
  const mh = menu.offsetHeight || 180;
  menu.style.left = `${Math.min(x, window.innerWidth - mw - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - mh - 8)}px`;
}

function openItemContextMenu(x, y, winId, state, item) {
  const items = [
    {
      label: item.isDir ? `📂 ${t("ctxOpen")}` : `🔬 ${t("ctxInspect")}`,
      action: () => (item.isDir ? state.load(item.path) : inspectFile(item.path)),
    },
    {
      label: `ⓘ ${t("infoBtn")}`,
      action: () => openInfoModal(item.path),
    },
    { sep: true },
    {
      label: `🔐 ${t("ctxPerms")}`,
      action: () => { activeFileMgrId = winId; openChmodModal(item.path, item.modeInt); },
    },
    {
      label: `✏️ ${t("renameTitle")}`,
      action: () => { activeFileMgrId = winId; openRenameModal(item.path, item.name); },
    },
  ];
  if (!item.isDir) {
    items.push({
      label: `⬇ ${t("ctxDownload")}`,
      action: () => {
        const a = document.createElement("a");
        a.href = `/api/file?path=${encodeURIComponent(item.path)}`;
        a.download = item.name;
        a.click();
      },
    });
  }
  items.push({ sep: true }, {
    label: `🗑 ${t("deleteBtn")}`,
    danger: true,
    action: () => { activeFileMgrId = winId; deleteEntry(item.path, item.name); },
  });
  showContextMenu(x, y, items);
}

function confirmOverwrite(filename) {
  return new Promise((resolve) => {
    document.getElementById("overwrite-filename").textContent = filename;
    const modal = document.getElementById("overwrite-modal");
    modal.style.display = "flex";
    const done = (val) => {
      modal.style.display = "none";
      resolve(val);
    };
    document.getElementById("overwrite-cancel").onclick = () => done(false);
    document.getElementById("overwrite-confirm").onclick = () => done(true);
  });
}

async function openInfoModal(path) {
  const res = await fetch(apiUrl(`/api/info?path=${encodeURIComponent(path)}`));
  if (!res.ok) return;
  const info = await res.json();
  document.getElementById("info-modal-title").textContent = `${info.name || "/"} — ${t("infoBtn")}`;
  const modified = new Date(info.modTime * 1000).toLocaleString(currentLang === "tr" ? "tr-TR" : "en-US");
  let html = `${t("locationLabel")} <strong>${escapeHtml(info.path)}</strong><br>`;
  html += `${t("colPerms")}: <strong>${escapeHtml(info.modeOctal)}</strong><br>`;
  if (info.isDir) {
    html += `${t("subfoldersWord")}: <strong>${info.dirCount}</strong><br>`;
    html += `${t("filesWord")}: <strong>${info.fileCount}</strong><br>`;
  }
  html += `${t("colSize")}: <strong>${formatBytes(info.totalSize)}</strong><br>`;
  html += `Modified: <strong>${escapeHtml(modified)}</strong>`;
  document.getElementById("info-modal-body").innerHTML = html;
  document.getElementById("info-modal").style.display = "flex";
}

// ============================================================
// Event Wiring
// ============================================================
document.getElementById("dock-fullscreen").onclick = toggleFullscreen;
document.addEventListener("fullscreenchange", syncFullscreenLabel);

document.getElementById("btn-lang").onclick = () => {
  currentLang = currentLang === "tr" ? "en" : "tr";
  userProfile.preferences.lang = currentLang;
  saveProfile();
  applyLanguage();
};

document.getElementById("btn-control-center").onclick = (e) => {
  e.stopPropagation();
  toggleControlCenter();
};
document.addEventListener("click", (e) => {
  const cc = document.getElementById("control-center");
  if (cc.style.display !== "none" && !e.target.closest("#control-center") && !e.target.closest("#btn-control-center")) {
    toggleControlCenter(false);
  }
});

document.getElementById("cc-new-files").onclick = () => {
  toggleControlCenter(false);
  createFileManagerWindow("/");
};
document.getElementById("cc-open-monitor").onclick = () => {
  toggleControlCenter(false);
  openWindow("win-monitor");
};

document.getElementById("btn-snap-left").onclick = () => snapActiveWindow("left");
document.getElementById("btn-snap-right").onclick = () => snapActiveWindow("right");
document.getElementById("btn-tile-all").onclick = tileAllWindows;
document.getElementById("dock-tile").onclick = tileAllWindows;

document.getElementById("btn-activities").onclick = () => createFileManagerWindow("/");
document.getElementById("dock-new-files").onclick = () => {
  const closed = Array.from(fileManagers.keys()).find((id) => document.getElementById(id).style.display === "none");
  if (closed) openWindow(closed);
  else createFileManagerWindow("/");
};

// Desktop icons: single-click selects, double-click opens
function selectDesktopIcon(el) {
  document.querySelectorAll(".desktop-icon").forEach((d) => d.classList.remove("selected"));
  if (el) el.classList.add("selected");
}
document.getElementById("desktop").addEventListener("click", (e) => {
  if (!e.target.closest(".desktop-icon")) selectDesktopIcon(null);
});
document.getElementById("desktop").addEventListener("contextmenu", (e) => {
  if (e.target.closest(".os-window")) return;
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY, [
    {
      label: `📁 ${t("newFolder")}`,
      action: () => {
        if (!activeFileMgrId || !fileManagers.has(activeFileMgrId)) createFileManagerWindow("/");
        openCreateModal("folder");
      },
    },
    {
      label: `📄 ${t("newFile")}`,
      action: () => {
        if (!activeFileMgrId || !fileManagers.has(activeFileMgrId)) createFileManagerWindow("/");
        openCreateModal("file");
      },
    },
    { sep: true },
    { label: `>_ ${t("ctxOpenTerm")}`, action: () => openWindow("win-terminal") },
    { label: t("tileAll"), action: tileAllWindows },
    { sep: true },
    { label: `ⓘ ${t("ctxSysInfo")}`, action: () => openWindow("win-monitor") },
    { label: t("refresh"), action: () => { refreshAllFileManagers(); loadLiveMetrics(); } },
  ]);
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#context-menu")) hideContextMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideContextMenu();
});
const filesIcon = document.getElementById("icon-open-files");
filesIcon.onclick = () => selectDesktopIcon(filesIcon);
filesIcon.ondblclick = () => createFileManagerWindow("/");

document.querySelectorAll(".desktop-icon[data-open]").forEach((btn) => {
  btn.onclick = () => selectDesktopIcon(btn);
  btn.ondblclick = () => openWindow(btn.dataset.open);
});
document.querySelectorAll("[data-dock]").forEach((btn) => {
  btn.onclick = () => {
    const win = document.getElementById(btn.dataset.dock);
    if (win.style.display === "none") openWindow(btn.dataset.dock);
    else if (!win.classList.contains("active-win")) focusWindow(btn.dataset.dock);
    else closeWindow(btn.dataset.dock);
  };
});

document.querySelectorAll(".tab").forEach((el) => {
  el.onclick = () => setTab(el.dataset.tab);
});

document.getElementById("wasm-search-input").oninput = (e) => runWasmSearch(e.target.value);
document.getElementById("btn-bench").onclick = runWasmBenchmark;
document.querySelectorAll("[data-montab]").forEach((b) => {
  b.onclick = () => setMonTab(b.dataset.montab);
});
document.getElementById("btn-mon-refresh").onclick = () => {
  loadLiveMetrics();
  loadDiagnostics();
};
document.getElementById("btn-save-file").onclick = saveCurrentFile;
document.getElementById("btn-format-json").onclick = () => {
  const editor = document.getElementById("file-editor");
  try {
    editor.value = JSON.stringify(JSON.parse(editor.value), null, 2);
    updateEditorGutterAndCursor();
  } catch (err) {
    document.getElementById("editor-dirty-state").textContent = `JSON Error: ${err.message}`;
    document.getElementById("editor-dirty-state").style.color = "#f85149";
  }
};
document.getElementById("btn-replace-all").onclick = () => {
  const find = document.getElementById("wasm-search-input").value;
  const rep = document.getElementById("wasm-replace-input").value;
  if (!find) return;
  const editor = document.getElementById("file-editor");
  editor.value = editor.value.split(find).join(rep);
  updateEditorGutterAndCursor();
  runWasmSearch(find);
};

const fileEditorEl = document.getElementById("file-editor");
fileEditorEl.addEventListener("input", updateEditorGutterAndCursor);
fileEditorEl.addEventListener("click", updateEditorGutterAndCursor);
fileEditorEl.addEventListener("keyup", updateEditorGutterAndCursor);
fileEditorEl.addEventListener("scroll", () => {
  document.getElementById("editor-gutter").scrollTop = fileEditorEl.scrollTop;
});
fileEditorEl.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    saveCurrentFile();
  } else if (e.key === "Tab") {
    e.preventDefault();
    const start = fileEditorEl.selectionStart;
    const end = fileEditorEl.selectionEnd;
    fileEditorEl.value = fileEditorEl.value.slice(0, start) + "  " + fileEditorEl.value.slice(end);
    fileEditorEl.selectionStart = fileEditorEl.selectionEnd = start + 2;
    updateEditorGutterAndCursor();
  }
});

document.querySelectorAll(".chmod-grid input[type=checkbox]").forEach((cb) => {
  cb.onchange = updateChmodPreview;
});
document.getElementById("chmod-cancel").onclick = () => {
  document.getElementById("chmod-modal").style.display = "none";
};
document.getElementById("chmod-apply").onclick = applyChmod;

document.getElementById("create-cancel").onclick = () => {
  document.getElementById("create-modal").style.display = "none";
};
document.getElementById("create-confirm").onclick = submitCreateModal;
document.getElementById("create-name-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitCreateModal();
});

document.getElementById("delete-cancel").onclick = () => {
  document.getElementById("delete-modal").style.display = "none";
};
document.getElementById("delete-confirm").onclick = confirmDelete;

document.getElementById("rename-cancel").onclick = () => {
  document.getElementById("rename-modal").style.display = "none";
};
document.getElementById("rename-confirm").onclick = submitRenameModal;
document.getElementById("rename-new-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitRenameModal();
});
document.getElementById("info-close").onclick = () => {
  document.getElementById("info-modal").style.display = "none";
};

document.getElementById("br-go").onclick = () => navigateInternalBrowser();
document.getElementById("br-url").addEventListener("keydown", (e) => {
  if (e.key === "Enter") navigateInternalBrowser();
});
document.getElementById("br-reload").onclick = () => navigateInternalBrowser();
document.getElementById("br-back").onclick = () => {
  try { document.getElementById("br-frame").contentWindow.history.back(); } catch {}
};
document.getElementById("br-fwd").onclick = () => {
  try { document.getElementById("br-frame").contentWindow.history.forward(); } catch {}
};
document.getElementById("br-demo").onclick = startDemo8000;
document.getElementById("br-refresh-ports").onclick = loadListeningPorts;

document.getElementById("cc-copy-mcp").onclick = async () => {
  const cfg = JSON.stringify({
    mcpServers: {
      wasmos: {
        url: `${window.location.origin}/mcp`,
      },
    },
  }, null, 2);
  try { await navigator.clipboard.writeText(cfg); } catch {}
  const btn = document.getElementById("cc-copy-mcp");
  btn.textContent = t("mcpCopied");
  setTimeout(() => { btn.textContent = t("copyMcpBtn"); }, 1800);
};

document.querySelectorAll(".term-chip").forEach((chip) => {
  chip.onclick = () => {
    runTermCommand(chip.dataset.cmd);
    document.getElementById("term-input").focus();
  };
});

document.getElementById("term-output").addEventListener("click", () => {
  const sel = window.getSelection()?.toString();
  if (!sel) document.getElementById("term-input").focus();
});

document.getElementById("term-input").addEventListener("keydown", (e) => {
  const input = e.target;
  if (e.key === "Enter") {
    const cmd = input.value;
    input.value = "";
    runTermCommand(cmd);
  } else if (e.key === "Tab") {
    e.preventDefault();
    autocompleteTerm();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    if (termHistIdx + 1 < termHistory.length) {
      termHistIdx += 1;
      input.value = termHistory[termHistIdx];
    }
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    if (termHistIdx > 0) {
      termHistIdx -= 1;
      input.value = termHistory[termHistIdx];
    } else {
      termHistIdx = -1;
      input.value = "";
    }
  } else if (e.ctrlKey && e.key.toLowerCase() === "l") {
    e.preventDefault();
    document.getElementById("term-output").innerHTML = "";
  }
});

// ============================================================
// Account Switcher, PIN Verification & Control Panel
// ============================================================
let pendingSwitchAccount = null;

function renderAccountUI() {
  const active = getActiveAccount();
  const switcher = document.getElementById("account-switcher-list");
  const list = document.getElementById("accounts-list");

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
    const metaText = acc.type === "remote" && acc.vpsHost
      ? `${escapeHtml(acc.sshUser || "ubuntu")}@${escapeHtml(acc.vpsHost)} • :${acc.tunnelPort || 9090}`
      : `${acc.type} • ${escapeHtml(acc.endpoint || window.location.origin)}`;
    const sshCmd = acc.type === "remote" && acc.vpsHost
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
      accountsList = accountsList.filter((a) => a.id !== acc.id);
      if (activeAccountId === acc.id) activeAccountId = accountsList[0].id;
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
  activeAccountId = acc.id;
  saveAccounts();
  renderAccountUI();
  await loadSysInfo();
  await loadLiveMetrics();
  await loadListeningPorts();
  refreshAllFileManagers();
  if (document.getElementById("win-monitor").style.display !== "none") {
    loadDiagnostics();
  }
}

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
  toggleControlCenter(false);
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
  const newAcc = {
    id: `acc-${Date.now()}`,
    name,
    type,
    vpsHost: type === "remote" ? vpsHost : "",
    sshUser: type === "remote" ? sshUser : "",
    tunnelPort: type === "remote" ? tunnelPort : 8080,
    endpoint: type === "remote" ? `http://localhost:${tunnelPort}` : "",
    pinHash: pin ? hashPinWithWasm(pin) : "",
  };
  accountsList.push(newAcc);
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
function submitPinVerify() {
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
}
document.getElementById("pin-submit").onclick = submitPinVerify;
document.getElementById("pin-verify-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitPinVerify();
});

window.addEventListener("DOMContentLoaded", async () => {
  bindWindowBehaviors(document.getElementById("win-inspector"));
  bindWindowBehaviors(document.getElementById("win-monitor"));
  bindWindowBehaviors(document.getElementById("win-browser"));
  bindWindowBehaviors(document.getElementById("win-terminal"));
  bindWindowBehaviors(document.getElementById("win-accounts"));
  renderAccountUI();
  appendTermEntry(`<span style="color:#9ece6a">Terminal</span> • <span style="color:#7dcfff">/workspace</span>`);
  setInterval(updateClock, 15000);
  await initWasm();
  await loadSysInfo();
  await loadLiveMetrics();
  setInterval(loadLiveMetrics, 2000);
  await loadListeningPorts();
  renderTermPrompt(true);
  updateDockState();
  applyLanguage();
});
