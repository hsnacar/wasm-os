// ============================================================
// Core State: Accounts, Portable User Profile & Shared Helpers
// ============================================================

export const ACCOUNTS_STORAGE_KEY = "wasmos_accounts_v1";
export const ACTIVE_ACCOUNT_KEY = "wasmos_active_account_v1";
export const PROFILE_STORAGE_KEY = "wasmos_profile_v1";
export const PROJECTS_STORAGE_KEY = "wasmos_projects_v1";
export const DB_CONNS_STORAGE_KEY = "wasmos_db_connections_v1";
export const LOCAL_DB_PATH_KEY = "wasmos_local_db_path";

export function getLocalDbPath() {
  return localStorage.getItem(LOCAL_DB_PATH_KEY) || "";
}

export function setLocalDbPath(p) {
  if (p) localStorage.setItem(LOCAL_DB_PATH_KEY, p);
}

export const encoder = new TextEncoder();
export const decoder = new TextDecoder("utf-8", { fatal: false });

export const runtime = {
  currentUser: "user",
  currentHostname: "linux",
  currentRootPath: "/",
  userGroups: [],
  allowedDirs: [],
  activeFileMgrId: null,
  activeWinId: null,
  fileManagers: new Map(), // winId -> FileManager instance
  onLanguageChange: [],
};

export function loadAccounts() {
  try {
    const raw = localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) return arr;
    }
  } catch {}
  return [];
}

let accountsList = loadAccounts();
let activeAccountId = localStorage.getItem(ACTIVE_ACCOUNT_KEY) || accountsList[0]?.id || "";
let activeLinuxUser = "";
let superUserFlag = false;

export function getActiveLinuxUser() {
  return activeLinuxUser;
}

export function setActiveLinuxUser(u) {
  activeLinuxUser = u || "";
}

export function getIsSuperUser() {
  return superUserFlag;
}

export function setIsSuperUser(v) {
  superUserFlag = Boolean(v);
}

export function getAccountsList() {
  return accountsList;
}

export function setAccountsList(next) {
  accountsList = next;
}

export function getActiveAccountId() {
  return activeAccountId;
}

export function setActiveAccountId(id) {
  activeAccountId = id;
}

export function getActiveAccount() {
  return accountsList.find((a) => a.id === activeAccountId) || accountsList[0] || { id: "", name: "Local", type: "local", endpoint: "" };
}

function profileApiUrl(path) {
  const acc = getActiveAccount();
  let base = (acc?.endpoint || "").replace(/\/+$/, "");
  if (!base && acc?.type === "remote" && acc?.tunnelPort) {
    base = `${window.location.protocol}//${window.location.hostname}:${acc.tunnelPort}`;
  }
  return `${base}${path}`;
}

function localDbHeaders(extra = {}) {
  const dbPath = getLocalDbPath();
  return dbPath ? { ...extra, "X-Wasmos-DB": dbPath } : { ...extra };
}

export async function syncConnectionsFromLocalSQLite() {
  try {
    const stRes = await fetch("/api/storage/status", { headers: localDbHeaders() });
    if (stRes.ok) {
      const stData = await stRes.json();
      if (stData.dbPath && !getLocalDbPath()) {
        setLocalDbPath(stData.dbPath);
      }
    }
    const res = await fetch("/api/storage/state", { headers: localDbHeaders() });
    if (!res.ok) return false;
    const srv = await res.json();
    if (Array.isArray(srv.connections)) {
      if (srv.connections.length > 0) {
        accountsList = srv.connections;
        if (!accountsList.some((a) => a.id === activeAccountId)) {
          activeAccountId = accountsList[0].id;
        }
        localStorage.removeItem(ACCOUNTS_STORAGE_KEY);
        localStorage.removeItem(PROJECTS_STORAGE_KEY);
        localStorage.removeItem(PROFILE_STORAGE_KEY);
        localStorage.removeItem(DB_CONNS_STORAGE_KEY);
        return true;
      }
      if (accountsList.length === 0) {
        return true;
      }
    }
    // First-time migration: persist existing accountsList into Local SQLite
    await fetch("/api/storage/state", {
      method: "POST",
      headers: localDbHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ connections: accountsList }),
    });
    return true;
  } catch {
    return false;
  }
}

export function saveAccounts() {
  fetch("/api/storage/state", {
    method: "POST",
    headers: localDbHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ connections: accountsList }),
  }).catch(() => {});
  saveProfile();
}

export function loadProjects() {
  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch {}
  return [];
}

let projectsList = loadProjects();

export function getProjectsList() {
  return projectsList;
}

export function setProjectsList(next) {
  projectsList = Array.isArray(next) ? next : [];
}

export function saveProjects() {
  localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projectsList));
  saveProfile();
}

const DEFAULT_PROFILE = {
  schemaVersion: 1,
  updatedAt: null,
  preferences: {
    lang: localStorage.getItem("wasmos_lang") || "tr",
    theme: "default",
    fileManager: { viewMode: "list", sortBy: "name", sortAsc: true },
    allowedHosts: [],
  },
  session: {
    terminal: { cwd: "/", history: [] },
    browser: { lastUrl: "localhost:8000/" },
    windows: {},
  },
};

export function loadProfile() {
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
        fileManager: {
          ...DEFAULT_PROFILE.preferences.fileManager,
          ...(parsed.preferences?.fileManager || {}),
        },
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

export let userProfile = loadProfile();
let profileSyncTimer = null;
let activeStorageMode = "sqlite";

export function getActiveStorageMode() {
  return activeStorageMode;
}

export function getDbConnectionsRaw() {
  try {
    const raw = localStorage.getItem(DB_CONNS_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function saveDbConnectionsState(conns) {
  localStorage.setItem(DB_CONNS_STORAGE_KEY, JSON.stringify(conns || []));
  saveProfile();
}

function storageHeaders(extra = {}) {
  return activeLinuxUser ? { ...extra, "X-Wasmos-User": activeLinuxUser } : { ...extra };
}

export async function syncProfileToServer() {
  try {
    const acc = getActiveAccount();
    const payload =
      acc?.type === "remote"
        ? {
            schemaVersion: 1,
            updatedAt: userProfile.updatedAt,
            preferences: userProfile.preferences,
          }
        : userProfile;
    await fetch(profileApiUrl("/api/profile/state"), {
      method: "POST",
      headers: storageHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (activeStorageMode === "sqlite") {
      await fetch(profileApiUrl("/api/storage/state"), {
        method: "POST",
        headers: storageHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          projects: projectsList,
          dbConnections: getDbConnectionsRaw(),
          preferences: userProfile.preferences,
        }),
      });
    }
  } catch {}
}

export function applyTheme(theme) {
  const t = theme === "mono" ? "mono" : "default";
  document.documentElement.dataset.theme = t;
  return t;
}

export function setTheme(theme) {
  const t = applyTheme(theme);
  userProfile.preferences.theme = t;
  saveProfile();
}

export function getTheme() {
  return userProfile.preferences?.theme === "mono" ? "mono" : "default";
}

export async function loadServerStorageState() {
  try {
    const res = await fetch(profileApiUrl("/api/storage/state"), { headers: storageHeaders() });
    if (!res.ok) {
      activeStorageMode = "localstorage";
      return false;
    }
    const srv = await res.json();
    activeStorageMode = srv.mode === "localstorage" ? "localstorage" : "sqlite";
    if (activeStorageMode === "sqlite") {
      projectsList = Array.isArray(srv.projects) ? srv.projects : [];
      localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projectsList));
      if (Array.isArray(srv.dbConnections)) {
        localStorage.setItem(DB_CONNS_STORAGE_KEY, JSON.stringify(srv.dbConnections));
      }
      if (srv.preferences && typeof srv.preferences === "object") {
        userProfile.preferences = { ...userProfile.preferences, ...srv.preferences };
        applyTheme(userProfile.preferences.theme);
        localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(userProfile));
      }
      return true;
    } else {
      projectsList = loadProjects();
    }
    return false;
  } catch {
    activeStorageMode = "localstorage";
    return false;
  }
}

export async function switchServerStorageMode(mode) {
  const body =
    mode === "sqlite"
      ? {
          mode: "sqlite",
          projects: projectsList,
          dbConnections: getDbConnectionsRaw(),
          preferences: userProfile.preferences,
        }
      : { mode: "localstorage" };
  const res = await fetch(profileApiUrl("/api/storage/mode"), {
    method: "POST",
    headers: storageHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Storage mode change failed");
  activeStorageMode = data.mode || mode;
  return data;
}

export function saveProfile() {
  userProfile.updatedAt = new Date().toISOString();
  userProfile.accounts = accountsList;
  userProfile.activeAccountId = activeAccountId;
  userProfile.projects = projectsList;
  localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(userProfile));
  localStorage.setItem("wasmos_lang", userProfile.preferences.lang);
  clearTimeout(profileSyncTimer);
  profileSyncTimer = setTimeout(() => {
    syncProfileToServer();
  }, 400);
}

export async function syncStateFromServer() {
  try {
    const res = await fetch(profileApiUrl("/api/profile/state"));
    if (!res.ok) return false;
    const srv = await res.json();
    let changed = false;
    if (Array.isArray(srv.projects) && srv.projects.length > 0 && projectsList.length === 0) {
      projectsList = srv.projects;
      localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projectsList));
      changed = true;
    }
    if (Array.isArray(srv.accounts) && srv.accounts.length > 0 && accountsList.length <= 1 && !localStorage.getItem(ACCOUNTS_STORAGE_KEY)) {
      accountsList = srv.accounts;
      if (srv.activeAccountId) activeAccountId = srv.activeAccountId;
      localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accountsList));
      localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccountId);
      changed = true;
    }
    if (Array.isArray(srv.preferences?.allowedHosts) && srv.preferences.allowedHosts.length > 0 && getAllowedHosts().length === 0) {
      userProfile.preferences.allowedHosts = srv.preferences.allowedHosts;
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(userProfile));
      changed = true;
    }
    return changed;
  } catch {
    return false;
  }
}

export function exportFullBackup() {
  return JSON.stringify(
    {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      profile: userProfile,
      accounts: accountsList,
      activeAccountId,
      projects: projectsList,
    },
    null,
    2
  );
}

export function importFullBackup(jsonStr) {
  const data = JSON.parse(jsonStr);
  if (!data || typeof data !== "object") throw new Error("Invalid backup JSON");
  if (data.profile && data.profile.schemaVersion === 1) {
    userProfile = { ...loadProfile(), ...data.profile };
  }
  if (Array.isArray(data.accounts) && data.accounts.length > 0) {
    accountsList = data.accounts;
    activeAccountId = data.activeAccountId || accountsList[0].id;
    localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accountsList));
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccountId);
  }
  if (Array.isArray(data.projects)) {
    projectsList = data.projects;
    localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projectsList));
  }
  saveProfile();
}

export function getAllowedHosts() {
  return Array.isArray(userProfile.preferences?.allowedHosts) ? userProfile.preferences.allowedHosts : [];
}

export function normalizeHostInput(raw) {
  let s = (raw || "").trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").split("/")[0].split(":")[0].trim();
  return s;
}

export function isHostAllowed(hostname) {
  const h = normalizeHostInput(hostname);
  if (!h) return false;
  return getAllowedHosts().some((allowed) => {
    const a = normalizeHostInput(allowed);
    if (!a) return false;
    if (a === "*") return true;
    if (a.startsWith("*.")) {
      const base = a.slice(2);
      return h === base || h.endsWith("." + base);
    }
    return h === a;
  });
}

export async function addAllowedHost(raw) {
  const host = normalizeHostInput(raw);
  if (!host) return false;
  const list = getAllowedHosts();
  if (!list.includes(host)) {
    userProfile.preferences.allowedHosts = [...list, host];
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(userProfile));
    await syncProfileToServer();
  }
  return true;
}

export async function removeAllowedHost(host) {
  const list = getAllowedHosts();
  userProfile.preferences.allowedHosts = list.filter((h) => h !== host);
  localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(userProfile));
  await syncProfileToServer();
}

export function setUserProfile(next) {
  userProfile = next;
}

export function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function maskIP(val) {
  const s = String(val || "").trim();
  if (!s) return s;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) {
    const parts = s.split(".");
    return `${parts[0]}.${parts[1]}.${parts[2]}.***`;
  }
  if (s.includes(":") && /^[0-9a-fA-F:]+$/.test(s)) {
    const idx = s.lastIndexOf(":");
    return s.slice(0, idx + 1) + "***";
  }
  return s;
}

export function maskIPsInText(text) {
  return String(text || "").replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, "$1.$2.$3.***");
}
