// ============================================================
// Core State: Accounts, Portable User Profile & Shared Helpers
// ============================================================

export const ACCOUNTS_STORAGE_KEY = "wasmos_accounts_v1";
export const ACTIVE_ACCOUNT_KEY = "wasmos_active_account_v1";
export const PROFILE_STORAGE_KEY = "wasmos_profile_v1";
export const PROJECTS_STORAGE_KEY = "wasmos_projects_v1";

export const encoder = new TextEncoder();
export const decoder = new TextDecoder("utf-8", { fatal: false });

export const runtime = {
  currentUser: "user",
  currentHostname: "linux",
  currentRootPath: "/",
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
  return accountsList.find((a) => a.id === activeAccountId) || accountsList[0];
}

function profileApiUrl(path) {
  const acc = getActiveAccount();
  let base = (acc?.endpoint || "").replace(/\/+$/, "");
  if (!base && acc?.type === "remote" && acc?.tunnelPort) {
    base = `${window.location.protocol}//${window.location.hostname}:${acc.tunnelPort}`;
  }
  return `${base}${path}`;
}

export function saveAccounts() {
  localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accountsList));
  localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccountId);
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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {}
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
  return getAllowedHosts().some((allowed) => h === allowed || (allowed.startsWith("*.") && h.endsWith(allowed.slice(1))));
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
