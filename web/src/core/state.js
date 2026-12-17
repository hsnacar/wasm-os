// ============================================================
// Core State: Accounts, Portable User Profile & Shared Helpers
// ============================================================

export const ACCOUNTS_STORAGE_KEY = "wasmos_accounts_v1";
export const ACTIVE_ACCOUNT_KEY = "wasmos_active_account_v1";
export const PROFILE_STORAGE_KEY = "wasmos_profile_v1";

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

export function saveAccounts() {
  localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(accountsList));
  localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccountId);
}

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

export function saveProfile() {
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
