const BASE = process.env.WASMOS_URL || "http://localhost:17420";
const TEST_DB_PATH = process.env.WASMOS_TEST_DB || `/tmp/wasmos-ui-test-${Date.now()}.db`;
let passed = 0;
let failed = 0;

function assert(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`PASS | ${name}`);
  } else {
    failed++;
    console.log(`FAIL | ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}

async function jsonReq(path, body) {
  const headers = { "X-Wasmos-DB": TEST_DB_PATH };
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
}

async function run() {
  // 1. System & Metrics APIs
  const sys = await jsonReq("/api/sysinfo");
  assert("API /api/sysinfo", sys.status === 200 && sys.data.os === "linux", JSON.stringify(sys.data));

  const met = await jsonReq("/api/metrics");
  assert("API /api/metrics (CPU/RAM/HDD)", met.status === 200 && met.data.memTotalMB > 0 && met.data.diskTotalGB > 0);

  const diag = await jsonReq("/api/diagnostics");
  assert("API /api/diagnostics", diag.status === 200 && typeof diag.data.processes === "string");

  // 2. Files CRUD + Find + Info + Zip/Unzip
  await jsonReq("/api/mkdir", { path: "/__test_dir" });
  await jsonReq("/api/touch", { path: "/__test_dir/a.txt", content: "hello wasm" });
  const info = await jsonReq("/api/info?path=/__test_dir");
  assert("API /api/info folder stats", info.status === 200 && info.data.fileCount === 1);

  const find = await jsonReq("/api/find?path=/&q=a.txt");
  assert("API /api/find recursive", find.status === 200 && find.data.entries.some((e) => e.path === "/__test_dir/a.txt"));

  const zip = await jsonReq("/api/zip", { path: "/__test_dir" });
  assert("API /api/zip", zip.status === 200 && zip.data.zip === "__test_dir.zip");

  const unzip = await jsonReq("/api/unzip", { path: "/__test_dir.zip" });
  assert("API /api/unzip", unzip.status === 200 && unzip.data.extracted === 1);

  const chmod = await jsonReq("/api/chmod", { path: "/__test_dir/a.txt", mode: "0755" });
  assert("API /api/chmod", chmod.status === 200);

  const ren = await jsonReq("/api/rename", { oldPath: "/__test_dir/a.txt", newPath: "/__test_dir/b.txt" });
  assert("API /api/rename", ren.status === 200);

  await jsonReq("/api/delete", { path: "/__test_dir" });
  await jsonReq("/api/delete", { path: "/__test_dir.zip" });

  // 3. Terminal & MCP & Security Proxy
  const term = await jsonReq("/api/term/exec", { cwd: "/", command: "uname -s" });
  assert("API /api/term/exec", term.status === 200 && term.data.stdout.includes("Linux"));

  const mcp = await jsonReq("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert("API /mcp tools/list (42 tools)", mcp.status === 200 && mcp.data.result?.tools?.length === 42);

  const proxy22 = await fetch(`${BASE}/proxy/22/`);
  assert("Security: /proxy/22/ blocked", proxy22.status === 400);

  // 4. Real WebAssembly engine.wasm verification
  const wasmRes = await fetch(`${BASE}/engine.wasm`);
  assert("Wasm MIME application/wasm", wasmRes.headers.get("content-type")?.includes("application/wasm"));
  const wasmBuf = await wasmRes.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(wasmBuf, {});
  const w = instance.exports;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const sample = enc.encode("hello\nworld");
  const ptr = w.alloc(sample.length);
  new Uint8Array(w.memory.buffer, ptr, sample.length).set(sample);
  w.analyze_file(ptr, sample.length);
  const analysis = JSON.parse(dec.decode(new Uint8Array(w.memory.buffer, w.get_output_ptr(), w.get_output_len())));
  w.dealloc(ptr, sample.length);
  assert("Wasm analyze_file (SHA-256 + stats)", analysis.lines === 2 && analysis.words === 2 && analysis.sha256.length === 64);

  w.describe_mode(0o755);
  const modeDesc = JSON.parse(dec.decode(new Uint8Array(w.memory.buffer, w.get_output_ptr(), w.get_output_len())));
  assert("Wasm describe_mode(0755)", modeDesc.symbolic === "rwxr-xr-x");

  // 5. UI Consistency Audit (Modular HTML IDs + i18n keys)
  const html = await (await fetch(`${BASE}/`)).text();
  const modulePaths = [
    "/src/main.js",
    "/src/core/api.js",
    "/src/core/i18n.js",
    "/src/core/state.js",
    "/src/core/wasm.js",
    "/src/core/windowManager.js",
    "/src/components/OsWindow.js",
    "/src/components/Toolbar.js",
    "/src/modules/accounts/accounts.js",
    "/src/modules/apache/apache.js",
    "/src/modules/apps/apps.js",
    "/src/modules/browser/browser.js",
    "/src/modules/cleaner/cleaner.js",
    "/src/modules/database/database.js",
    "/src/modules/desktop/desktop.js",
    "/src/modules/files/files.js",
    "/src/modules/firewall/firewall.js",
    "/src/modules/inspector/inspector.js",
    "/src/modules/logs/logs.js",
    "/src/modules/media/media.js",
    "/src/modules/monitor/monitor.js",
    "/src/modules/nginx/nginx.js",
    "/src/modules/projects/projects.js",
    "/src/modules/terminal/terminal.js",
  ];
  const moduleTexts = await Promise.all(modulePaths.map(async (p) => {
    const r = await fetch(`${BASE}${p}`);
    if (!r.ok) throw new Error(`Failed to fetch ${p}: ${r.status}`);
    return r.text();
  }));
  const allJs = moduleTexts.join("\n");
  const i18nJs = moduleTexts[modulePaths.indexOf("/src/core/i18n.js")];

  const domCorpus = html + "\n" + allJs;
  const htmlIds = new Set([
    ...[...domCorpus.matchAll(/id="([^"]+)"/g)].map((m) => m[1]),
    ...[...allJs.matchAll(/(?:id|titleId):\s*"([^"]+)"/g)].map((m) => m[1]),
    ...[...allJs.matchAll(/\.id\s*=\s*"([^"]+)"/g)].map((m) => m[1]),
  ]);
  const missingIds = [...new Set([...allJs.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]))].filter((id) => !htmlIds.has(id));
  assert("UI Audit: Zero missing DOM IDs", missingIds.length === 0, JSON.stringify(missingIds));

  const dataI18n = [...new Set([
    ...[...domCorpus.matchAll(/data-i18n(?:-title|-placeholder)?="([^"]+)"/g)].map((m) => m[1]),
    ...[...allJs.matchAll(/(?:i18n|titleI18n|i18nPlaceholder):\s*"([^"]+)"/g)].map((m) => m[1]),
  ])];
  const missingTr = dataI18n.filter((k) => !i18nJs.includes(`${k}:`));
  assert("UI Audit: All data-i18n keys defined", missingTr.length === 0, JSON.stringify(missingTr));

  // 6. Stateful UI Workflow Verification (Search -> Edit -> Save preserves search)
  const hasSearchPreserve = allJs.includes("if (fm.isSearchResults && fm.filter) fm.findRecursive(fm.filter)");
  assert("UI Workflow: Save preserves active search results", hasSearchPreserve);

  const curBytes = enc.encode("hello\nworld\nnew_line");
  const p1 = w.alloc(sample.length);
  const p2 = w.alloc(curBytes.length);
  new Uint8Array(w.memory.buffer, p1, sample.length).set(sample);
  new Uint8Array(w.memory.buffer, p2, curBytes.length).set(curBytes);
  w.compute_diff(p1, sample.length, p2, curBytes.length);
  const diffOut = dec.decode(new Uint8Array(w.memory.buffer, w.get_output_ptr(), w.get_output_len()));
  w.dealloc(p1, sample.length);
  w.dealloc(p2, curBytes.length);
  assert("Wasm Workflow: compute_diff detects + new_line", diffOut.includes("+ new_line"));

  // 7. Pure HTML Project E2E Scenario (Create -> Edit -> Preview -> Terminal cd -> Brand/Theme)
  const favRes = await fetch(`${BASE}/favicon.svg`);
  assert("Brand: /favicon.svg served as image/svg+xml", favRes.status === 200 && favRes.headers.get("content-type")?.includes("image/svg+xml"));
  const modCss = await (await fetch(`${BASE}/styles/modules.css`)).text();
  assert("Browser Theme: .browser-frame default background #ffffff", /\.browser-frame\s*\{[^}]*background:\s*#ffffff/s.test(modCss));

  await jsonReq("/api/mkdir", { path: "/__ui_e2e_proj" });
  await jsonReq("/api/touch", { path: "/__ui_e2e_proj/index.html", content: "<html><body><div>Deneme</div></body></html>" });
  const listProj = await jsonReq("/api/list?path=/__ui_e2e_proj");
  assert("Project E2E: /api/list shows index.html", listProj.status === 200 && listProj.data.entries?.some((e) => e.name === "index.html"));

  const htmlRes1 = await fetch(`${BASE}/api/file?path=${encodeURIComponent("/__ui_e2e_proj/index.html")}`);
  const htmlBody1 = await htmlRes1.text();
  assert("Project E2E: HTML served as text/html with no-store", htmlRes1.headers.get("content-type")?.includes("text/html") && htmlRes1.headers.get("cache-control")?.includes("no-store") && htmlBody1.includes("Deneme"));

  await jsonReq("/api/touch", { path: "/__ui_e2e_proj/index.html", content: "<html><body><div>Deneme v2</div></body></html>" });
  const htmlBody2 = await (await fetch(`${BASE}/api/file?path=${encodeURIComponent("/__ui_e2e_proj/index.html")}`)).text();
  assert("Project E2E: Edit reflects immediately in Browser preview", htmlBody2.includes("Deneme v2"));

  const termProj = await jsonReq("/api/term/exec", { cwd: "/", command: "cd /__ui_e2e_proj && ls" });
  assert("Project E2E: Terminal cd to project folder", termProj.status === 200 && termProj.data.cwd === "/__ui_e2e_proj" && termProj.data.stdout.includes("index.html"));

  await jsonReq("/api/delete", { path: "/__ui_e2e_proj" });

  // 8. UFW, Nginx & Apps Endpoints + Today's UI Modules
  const ufwSt = await jsonReq("/api/ufw/status");
  assert("API /api/ufw/status (installed)", ufwSt.status === 200 && ufwSt.data.installed === true && typeof ufwSt.data.active === "boolean");
  const ufwLogs = await jsonReq("/api/ufw/logs");
  assert("API /api/ufw/logs", ufwLogs.status === 200 && Array.isArray(ufwLogs.data.lines));
  const ufwBad = await jsonReq("/api/ufw/rule", { action: "allow", target: "80;rm -rf /" });
  assert("Security: /api/ufw/rule rejects shell injection", ufwBad.status === 400);

  const ngxSt = await jsonReq("/api/nginx/status");
  assert("API /api/nginx/status (installed + sites + routes)", ngxSt.status === 200 && ngxSt.data.installed === true && Array.isArray(ngxSt.data.sites) && ngxSt.data.sites.length > 0 && Array.isArray(ngxSt.data.routes));
  const ngxSite = await jsonReq("/api/nginx/site?path=/etc/nginx/nginx.conf");
  assert("API /api/nginx/site reads nginx.conf", ngxSite.status === 200 && typeof ngxSite.data.content === "string" && ngxSite.data.content.length > 20);
  const ngxBad = await jsonReq("/api/nginx/site?path=/etc/passwd");
  assert("Security: /api/nginx/site blocks /etc/passwd", ngxBad.status === 400);
  const ngxLogs = await jsonReq("/api/nginx/logs?type=error");
  assert("API /api/nginx/logs", ngxLogs.status === 200 && Array.isArray(ngxLogs.data.lines));

  const appsSt = await jsonReq("/api/apps/list");
  assert("API /api/apps/list (apk/apt + installed + updateCount)", appsSt.status === 200 && ["apk", "apt"].includes(appsSt.data.manager) && Array.isArray(appsSt.data.installed) && appsSt.data.installed.length > 10 && typeof appsSt.data.updateCount === "number");

  const cleanSt = await jsonReq("/api/cleaner/scan");
  assert("API /api/cleaner/scan (targets + largeDirs)", cleanSt.status === 200 && Array.isArray(cleanSt.data.targets) && Array.isArray(cleanSt.data.largeDirs));

  // 9. Frontend Module Feature Audits (Apps, Browser, CodeMirror/Prettier/Markdown, PDF.js)
  const appsJs = moduleTexts[modulePaths.indexOf("/src/modules/apps/apps.js")];
  assert("UI Module Apps: update/upgrade summary + auto updates tab", appsJs.includes("appsUpdatesReady") && appsJs.includes('currentAppsTab = "updates"'));

  const browserJs = moduleTexts[modulePaths.indexOf("/src/modules/browser/browser.js")];
  assert("UI Module Browser: Responsive + Eruda DevTools + JSON tree", browserJs.includes("br-vp-mobile") && browserJs.includes("eruda.min.js") && browserJs.includes("buildJsonTree"));

  const inspectorJs = moduleTexts[modulePaths.indexOf("/src/modules/inspector/inspector.js")];
  assert("UI Module Inspector: CodeMirror + Prettier + Marked + Highlight.js", inspectorJs.includes("CodeMirror.fromTextArea") && inspectorJs.includes("window.prettier.format") && inspectorJs.includes("window.marked.parse") && inspectorJs.includes("window.hljs"));

  const mediaJs = moduleTexts[modulePaths.indexOf("/src/modules/media/media.js")];
  assert("UI Module Media: PDF.js viewer + page controls", mediaJs.includes("window.pdfjsLib") && mediaJs.includes("media-pdf-prev") && mediaJs.includes("media-pdf-next"));

  const stateJs = moduleTexts[modulePaths.indexOf("/src/core/state.js")];
  const accountsJs = moduleTexts[modulePaths.indexOf("/src/modules/accounts/accounts.js")];
  assert("UI Module Backup: Export/Import + server sync", stateJs.includes("exportFullBackup") && stateJs.includes("importFullBackup") && stateJs.includes("syncStateFromServer") && accountsJs.includes("btn-export-backup") && accountsJs.includes("btn-import-backup"));
  assert("UI Module Control Panel: 5-section sidebar + MCP tools", accountsJs.includes("switchCpSection") && accountsJs.includes("cp-pane-appearance") && accountsJs.includes("cp-pane-mcp") && accountsJs.includes("cp-pane-tools"));
  assert("UI Module Browser Allowlist: Control panel pane & /proxy-ext routing", accountsJs.includes("cp-pane-browserPerms") && browserJs.includes("/proxy-ext?url="));
  const proxyExtRes = await fetch(`${BASE}/proxy-ext?url=${encodeURIComponent("https://example.com")}`);
  assert("Security /proxy-ext blocks unallowed external domain (403)", proxyExtRes.status === 403);
  const dbJs = await (await fetch(`${BASE}/src/modules/database/database.js`)).text();
  assert("UI Module Database: Tabulator + PostgreSQL/MongoDB/Redis/SQLite", dbJs.includes("win-database") && dbJs.includes("Tabulator") && dbJs.includes("mongodb") && dbJs.includes("postgres"));
  const dbSql = await jsonReq("/api/db/query", { type: "sqlite", database: ":memory:", query: "SELECT 42 AS num, 'wasmos' AS app;" });
  assert("API /api/db/query (SQLite in-memory)", dbSql.status === 200 && dbSql.data.rowCount === 1 && dbSql.data.rows?.[0]?.app === "wasmos");
  const dbBad = await jsonReq("/api/db/test", { type: "unknown" });
  assert("API /api/db/test rejects unsupported db type (400)", dbBad.status === 400);

  // 9. Apache2 Manager, Zero-Port SSH Proxy, Profile Isolation & Guided Account Flows
  const apSt = await jsonReq("/api/apache/status");
  assert("API /api/apache/status responds with installed boolean", apSt.status === 200 && typeof apSt.data.installed === "boolean");
  const apSec = await jsonReq("/api/apache/site?path=/etc/passwd");
  assert("Security: /api/apache/site blocks /etc/passwd (403)", apSec.status === 403);
  const apacheJs = await (await fetch(`${BASE}/src/modules/apache/apache.js`)).text();
  const nginxJs = await (await fetch(`${BASE}/src/modules/nginx/nginx.js`)).text();
  assert("UI Module Apache2 & Nginx auto-close", apacheJs.includes("win-apache") && apacheJs.includes("closeWindow") && nginxJs.includes("closeWindow"));
  assert("UI Account Flows: Guided deploy/delete modals, window memory, zero tunnelPort", accountsJs.includes("vps-deploy-modal") && accountsJs.includes("acc-delete-modal") && accountsJs.includes("accountWindowMemory") && !accountsJs.includes("acc-tunnel-port"));
  assert("Security Profile Isolation: remote sync excludes accounts/projects", stateJs.includes('acc?.type === "remote"') && stateJs.includes("preferences: userProfile.preferences"));
  const uninstSafe = await jsonReq("/api/vps/uninstall", { host: "127.0.0.1", sshUser: "ubuntu", remoteDir: "/" });
  assert("Security: /api/vps/uninstall rejects unsafe remoteDir (400)", uninstSafe.status === 400);
  const tunList = await jsonReq("/api/vps/tunnels");
  assert("API /api/vps/tunnels returns tunnels array", tunList.status === 200 && Array.isArray(tunList.data.tunnels));
  const tunProxy = await fetch(`${BASE}/vps-tunnel/nonexistent_host/api/sysinfo`);
  assert("API /vps-tunnel/ returns 502 when tunnel inactive", tunProxy.status === 502);

  // 10. Per-Server SQLite Storage Mode & Isolated State
  const stStatus = await jsonReq("/api/storage/status");
  assert("API /api/storage/status returns mode & dbPath", stStatus.status === 200 && typeof stStatus.data.dbPath === "string");
  const stBadMode = await jsonReq("/api/storage/mode", { mode: "invalid" });
  assert("API /api/storage/mode rejects invalid mode (400)", stBadMode.status === 400);
  const stSave = await jsonReq("/api/storage/state", { projects: [{ id: "p1", name: "Test", path: "/tmp" }] });
  const stRead = await jsonReq("/api/storage/state");
  assert("API /api/storage/state persists & reads isolated SQLite state", stSave.status === 200 && stRead.status === 200 && Array.isArray(stRead.data.projects) && stRead.data.projects.some((p) => p.id === "p1"));
  await jsonReq("/api/storage/state", { projects: [] });
  assert("UI Module Storage: Control Panel SQLite toggle & state sync", accountsJs.includes("btn-storage-sqlite") && stateJs.includes("loadServerStorageState"));

  // 11. Pre-Desktop Login Screen, Logout, Linux User Management & Per-User SQLite
  const usrList = await jsonReq("/api/users/list");
  assert("API /api/users/list returns effectiveUser, isSuperUser & users", usrList.status === 200 && typeof usrList.data.isSuperUser === "boolean" && Array.isArray(usrList.data.users));
  const usrBadCreate = await jsonReq("/api/users/create", { username: "root", password: "secret" });
  assert("Security: /api/users/create rejects root or non-superuser (400/403)", usrBadCreate.status === 400 || usrBadCreate.status === 403);
  const usrBadDel = await jsonReq("/api/users/delete", { username: "root" });
  assert("Security: /api/users/delete rejects root or non-superuser (400/403)", usrBadDel.status === 400 || usrBadDel.status === 403);
  const apiJs = await (await fetch(`${BASE}/src/core/api.js`)).text();
  assert("UI Login & Logout: pre-desktop #os-login-screen & #pop-logout", html.includes("os-login-screen") && html.includes("pop-logout") && accountsJs.includes("logoutToLoginScreen"));
  assert("UI Linux Users & Per-User SQLite: X-Wasmos-User header & Control Panel", apiJs.includes("X-Wasmos-User") && stateJs.includes("X-Wasmos-User") && accountsJs.includes("cp-linux-user-form") && accountsJs.includes("switchLinuxUserOnCurrentServer"));
  assert("Local SQLite Connections: stores only dbPath in localStorage", stateJs.includes("syncConnectionsFromLocalSQLite") && stateJs.includes("wasmos_local_db_path") && html.includes("login-db-path"));
  const auditRes = await jsonReq("/api/audit/logs");
  assert("API /api/audit/logs returns user audit entries", auditRes.status === 200 && Array.isArray(auditRes.data.lines));
  const logsJs = moduleTexts[modulePaths.indexOf("/src/modules/logs/logs.js")];
  assert("UI Audit Logs & Empty Onboarding & Restricted Sandbox", logsJs.includes("__audit__") && logsJs.includes("/api/audit/logs") && accountsJs.includes("noConnectionsYet") && accountsJs.includes("syncRestrictedAppsVisibility"));
  const baseCss = await (await fetch(`${BASE}/styles/base.css`)).text();
  assert("UI Theme Monochrome: [data-theme='mono'], Control Panel & User Creation", baseCss.includes('data-theme="mono"') && accountsJs.includes("cp-theme-mono") && accountsJs.includes("lu-theme") && stateJs.includes("setTheme"));

  // 12. Linux Kernel Power: chmod/chown, Groups, ACL, Quotas, Process Isolation & System Auth Logs
  const grpList = await jsonReq("/api/groups/list");
  assert("API /api/groups/list returns groups & myDirs", grpList.status === 200 && Array.isArray(grpList.data.groups));
  const limRes = await jsonReq("/api/users/limits");
  assert("API /api/users/limits returns user quota info", limRes.status === 200 && typeof limRes.data.username === "string");
  const aclRes = await jsonReq("/api/fs/acl?path=/");
  assert("API /api/fs/acl returns ACL info or host availability", aclRes.status === 200 && typeof aclRes.data.available === "boolean");
  const desktopJs = moduleTexts[modulePaths.indexOf("/src/modules/desktop/desktop.js")];
  const filesJs = moduleTexts[modulePaths.indexOf("/src/modules/files/files.js")];
  const monitorJs = moduleTexts[modulePaths.indexOf("/src/modules/monitor/monitor.js")];
  assert("UI Phase 1-3: chmod/chown/recursive/ACL modal & group dirs", html.includes("chmod-owner-input") && html.includes("chmod-acl-add") && desktopJs.includes("/api/fs/chown") && filesJs.includes("allowedDirs"));
  assert("UI Phase 2-5: Linux Groups, Quotas, Process Kill & System Auth Logs", accountsJs.includes("cp-linux-groups-card") && accountsJs.includes("/api/users/limits") && monitorJs.includes("/api/proc/kill") && logsJs.includes("__sysauth__"));

  // 13. Toast Notifications & Input Validation
  const notifyJs = await (await fetch(`${BASE}/src/core/notify.js`)).text();
  const validateJs = await (await fetch(`${BASE}/src/core/validate.js`)).text();
  assert("UI Notification Center: notify.js & os-toast CSS", notifyJs.includes("showNotification") && baseCss.includes("os-toast-container") && baseCss.includes("input-invalid"));
  assert("UI Input Validation: strict int/port/name/host bindings", validateJs.includes("bindStrictIntInput") && validateJs.includes("validateLinuxName") && accountsJs.includes("bindStrictIntInput") && desktopJs.includes("bindLinuxNameInput"));
  const termAllowRes = await jsonReq("/api/term/allowlist");
  assert("API /api/term/allowlist & Control Panel Sudo Allowlist UI", termAllowRes.status === 200 && Array.isArray(termAllowRes.data.allowlist) && accountsJs.includes("cp-term-allowlist-card"));
  const cronListRes = await jsonReq("/api/cron/list");
  const cronJs = await (await fetch(`${BASE}/src/modules/cron/cron.js`)).text();
  assert("API /api/cron/list & Cron Window UI", cronListRes.status === 200 && Array.isArray(cronListRes.data.jobs) && html.includes("win-cron") && cronJs.includes("cron-form-card"));
  const dockerListRes = await jsonReq("/api/docker/list");
  assert("API /api/docker/list & Monitor Docker Management UI", dockerListRes.status === 200 && typeof dockerListRes.data.installed === "boolean" && typeof dockerListRes.data.canManage === "boolean" && monitorJs.includes("loadDockerContainers"));
  const aiCfgRes = await jsonReq("/api/ai/config");
  const aiJs = await (await fetch(`${BASE}/src/modules/ai/ai.js`)).text();
  assert("API /api/ai/config & AI Assistant Window UI", aiCfgRes.status === 200 && typeof aiCfgRes.data.hasKey === "boolean" && html.includes("win-ai") && aiJs.includes("/api/ai/chat"));
  const f2bRes = await jsonReq("/api/fail2ban/status");
  const f2bJs = await (await fetch(`${BASE}/src/modules/fail2ban/fail2ban.js`)).text();
  assert("API /api/fail2ban/status & Fail2ban Window UI", f2bRes.status === 200 && typeof f2bRes.data.installed === "boolean" && html.includes("win-fail2ban") && f2bJs.includes("checkFail2banAvailability"));
  const mailRes = await jsonReq("/api/mail/status");
  const mailJs = await (await fetch(`${BASE}/src/modules/mail/mail.js`)).text();
  assert("API /api/mail/status & Mail Server Window UI", mailRes.status === 200 && typeof mailRes.data.installed === "boolean" && html.includes("win-mail") && mailJs.includes("checkMailAvailability"));
  const k8sRes = await jsonReq("/api/k8s/status");
  const k8sJs = await (await fetch(`${BASE}/src/modules/k8s/k8s.js`)).text();
  assert("API /api/k8s/status & Kubernetes Window UI", k8sRes.status === 200 && typeof k8sRes.data.installed === "boolean" && html.includes("win-k8s") && k8sJs.includes("checkK8sAvailability"));
  const officeRes = await jsonReq("/api/office/status");
  const officeJs = await (await fetch(`${BASE}/src/modules/office/office.js`)).text();
  assert("API /api/office/status & LibreOffice Docker UI", officeRes.status === 200 && typeof officeRes.data.dockerInstalled === "boolean" && html.includes("win-office") && officeJs.includes("loadOfficeStatus") && officeJs.includes("office-libre-frame"));
  const gitRes = await jsonReq("/api/git/status");
  const gitJs = await (await fetch(`${BASE}/src/modules/git/git.js`)).text();
  assert("API /api/git/status & Git/GitHub Window UI", gitRes.status === 200 && typeof gitRes.data.gitInstalled === "boolean" && html.includes("win-git") && gitJs.includes("loadGitStatus"));

  console.log(`\nSUMMARY: ${passed}/${passed + failed} passed`);
  if (failed > 0) process.exit(1);
}

run().catch((e) => { console.error(e); process.exit(1); });
