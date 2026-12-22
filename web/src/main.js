// ============================================================
// WasmOS Entry Point (Modular ES Bootstrap)
// ============================================================
import { applyLanguage, getLang } from "./core/i18n.js";
import { userProfile, setUserProfile, saveProfile, syncStateFromServer, loadServerStorageState, syncConnectionsFromLocalSQLite, getLocalDbPath, applyTheme } from "./core/state.js";
import { initWasm } from "./core/wasm.js";
import { updateDockState } from "./core/windowManager.js";

import { initDesktopModule, setFileManagerLauncher } from "./modules/desktop/desktop.js";
import { createFileManagerWindow } from "./modules/files/files.js";
import { initInspectorModule } from "./modules/inspector/inspector.js";
import { initMediaModule } from "./modules/media/media.js";
import { initMonitorModule, loadSysInfo, loadLiveMetrics } from "./modules/monitor/monitor.js";
import { initBrowserModule, loadListeningPorts } from "./modules/browser/browser.js";
import { initTerminalModule } from "./modules/terminal/terminal.js";
import { initAccountsModule } from "./modules/accounts/accounts.js";
import { initLogsModule } from "./modules/logs/logs.js";
import { initProjectsModule } from "./modules/projects/projects.js";
import { initFirewallModule } from "./modules/firewall/firewall.js";
import { initNginxModule } from "./modules/nginx/nginx.js";
import { initApacheModule } from "./modules/apache/apache.js";
import { initAppsModule } from "./modules/apps/apps.js";
import { initCleanerModule } from "./modules/cleaner/cleaner.js";
import { initDatabaseModule } from "./modules/database/database.js";
import { initCronModule } from "./modules/cron/cron.js";
import { initAIModule } from "./modules/ai/ai.js";
import { initFail2banModule } from "./modules/fail2ban/fail2ban.js";
import { initMailModule } from "./modules/mail/mail.js";
import { initK8sModule } from "./modules/k8s/k8s.js";
import { initOfficeModule } from "./modules/office/office.js";
import { initGitModule } from "./modules/git/git.js";

// Portable profile API (kept for export/import readiness)
window.WasmOSProfile = {
  getState: () => structuredClone(userProfile),
  exportJSON: () => JSON.stringify(userProfile, null, 2),
  importJSON: (jsonStr) => {
    const incoming = JSON.parse(jsonStr);
    if (!incoming || incoming.schemaVersion !== 1) throw new Error("Unsupported profile schema");
    setUserProfile(incoming);
    saveProfile();
    applyLanguage();
  },
  exportBundleUrl: () => "/api/bundle/export",
};

window.addEventListener("DOMContentLoaded", async () => {
  await syncConnectionsFromLocalSQLite();
  const dbLabel = document.getElementById("login-db-path");
  if (dbLabel) dbLabel.textContent = getLocalDbPath() ? `💾 ${getLocalDbPath()}` : "";
  await syncStateFromServer();
  await loadServerStorageState();

  // 1. Mount all OS window modules via unified OsWindow + Toolbar components
  setFileManagerLauncher(createFileManagerWindow);
  initInspectorModule();
  initMediaModule();
  initMonitorModule();
  initBrowserModule();
  initTerminalModule();
  initAccountsModule();
  initLogsModule();
  initFirewallModule();
  initNginxModule();
  initApacheModule();
  initAppsModule();
  initCleanerModule();
  initDatabaseModule();
  initCronModule();
  initAIModule();
  initFail2banModule();
  initMailModule();
  initK8sModule();
  initOfficeModule();
  initGitModule();
  initDesktopModule();
  initProjectsModule();

  // 2. Initialize WebAssembly & Backend telemetry
  await initWasm();
  await loadSysInfo();
  await loadLiveMetrics();
  setInterval(loadLiveMetrics, 2000);
  await loadListeningPorts();

  // 3. Finalize UI state & i18n
  updateDockState();
  applyLanguage();
  applyTheme(userProfile.preferences?.theme || "default");
  document.documentElement.lang = getLang();
});
