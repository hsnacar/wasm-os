// ============================================================
// Module: Interactive PTY Terminal (xterm.js + WebSocket + Multi-Tab)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl } from "../../core/api.js";
import { getActiveAccountId, getActiveLinuxUser, userProfile } from "../../core/state.js";

const tabs = []; // { id, title, term, fitAddon, ws, pane }
let activeTabId = null;
let tabCounter = 0;
let resizeObserver = null;

function getInitialCwd() {
  const map = userProfile.session.terminalCwdByAccount || {};
  return map[getActiveAccountId()] || "/";
}

function buildWsUrl(cwd) {
  const u = getActiveLinuxUser();
  const userQ = u ? `&user=${encodeURIComponent(u)}` : "";
  const httpPath = apiUrl(`/api/term/ws?cwd=${encodeURIComponent(cwd)}${userQ}`);
  const full = httpPath.startsWith("http")
    ? httpPath
    : `${window.location.origin}${httpPath}`;
  return full.replace(/^http/i, "ws");
}

export function initTerminalModule() {
  const toolbar = createToolbar({
    groups: [
      {
        items: [
          { type: "span", id: "term-tabs", className: "term-tabs" },
          { type: "button", id: "term-new-tab", className: "btn btn-sm", text: "+", title: "Yeni Sekme", onClick: () => createTerminalTab(getInitialCwd()) },
        ],
      },
      {
        items: [
          { type: "button", className: "term-chip", text: "sudo -i", dataset: { cmd: "sudo -i" } },
          { type: "button", className: "term-chip", text: "htop", dataset: { cmd: "htop" } },
          { type: "button", className: "term-chip", text: "ss -tulpn", dataset: { cmd: "ss -tulpn" } },
          { type: "button", className: "term-chip", text: "df -h", dataset: { cmd: "df -h" } },
          { type: "button", className: "term-chip", text: "free -m", dataset: { cmd: "free -m" } },
          { type: "button", className: "term-chip", text: "ps aux", dataset: { cmd: "ps aux" } },
          { type: "button", className: "term-chip", text: "clear", dataset: { cmd: "clear" } },
        ],
      },
    ],
  });

  createOsWindow({
    id: "win-terminal",
    title: "Terminal",
    titleI18n: "terminalTitle",
    geometry: { top: 84, left: 160, width: 740, height: 480 },
    toolbar,
    body: `<div id="term-stage" class="term-stage"></div>`,
    onOpen: () => {
      if (tabs.length === 0) createTerminalTab(getInitialCwd());
      setTimeout(() => fitActiveTab(), 30);
    },
  });

  document.querySelectorAll("#win-terminal .term-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      runTermCommand(btn.dataset.cmd);
    });
  });

  const stage = document.getElementById("term-stage");
  resizeObserver = new ResizeObserver(() => fitActiveTab());
  resizeObserver.observe(stage);
}

function createTerminalTab(cwd = "/") {
  tabCounter += 1;
  const id = `term-tab-${tabCounter}`;
  const title = `zsh #${tabCounter}`;

  const stage = document.getElementById("term-stage");
  const pane = document.createElement("div");
  pane.className = "term-pane";
  pane.id = id;
  stage.appendChild(pane);

  if (!window.Terminal || !window.FitAddon) {
    pane.innerHTML = `<div class="empty">xterm.js yüklenemedi (internet bağlantısını kontrol edin).</div>`;
    const tab = { id, title, term: null, fitAddon: null, ws: null, pane };
    tabs.push(tab);
    switchTab(id);
    return tab;
  }

  const term = new window.Terminal({
    cursorBlink: true,
    fontSize: 12,
    lineHeight: 1.3,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    theme: {
      background: "#0d1017",
      foreground: "#c0caf5",
      cursor: "#7dcfff",
      selectionBackground: "rgba(88, 166, 255, 0.3)",
      black: "#15161e",
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      blue: "#7aa2f7",
      magenta: "#bb9af7",
      cyan: "#7dcfff",
      white: "#a9b1d6",
    },
  });
  const fitAddon = new window.FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(pane);

  const ws = new WebSocket(buildWsUrl(cwd));
  ws.binaryType = "arraybuffer";
  const dec = new TextDecoder();

  ws.onopen = () => {
    fitAddon.fit();
    sendResize(ws, term);
    term.focus();
  };
  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      term.write(dec.decode(ev.data, { stream: true }));
    } else {
      term.write(String(ev.data));
    }
  };
  ws.onclose = () => {
    term.write("\r\n\x1b[33m[Oturum kapandı — yeniden başlatmak için + ile yeni sekme açın]\x1b[0m\r\n");
  };

  term.onData((data) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  });
  term.onResize(({ cols, rows }) => {
    sendResize(ws, { cols, rows });
  });

  const tab = { id, title, term, fitAddon, ws, pane };
  tabs.push(tab);
  switchTab(id);
  return tab;
}

function sendResize(ws, term) {
  if (ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
    ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
  }
}

function fitActiveTab() {
  const tab = tabs.find((t) => t.id === activeTabId);
  if (!tab?.fitAddon || !tab.term) return;
  try {
    tab.fitAddon.fit();
    sendResize(tab.ws, tab.term);
  } catch {}
}

function switchTab(id) {
  activeTabId = id;
  for (const t of tabs) {
    t.pane.classList.toggle("active", t.id === id);
  }
  renderTabsBar();
  setTimeout(() => {
    fitActiveTab();
    tabs.find((t) => t.id === id)?.term?.focus();
  }, 20);
}

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [removed] = tabs.splice(idx, 1);
  try { removed.ws?.close(); } catch {}
  try { removed.term?.dispose(); } catch {}
  removed.pane.remove();

  if (tabs.length === 0) {
    activeTabId = null;
    createTerminalTab(getInitialCwd());
  } else if (activeTabId === id) {
    switchTab(tabs[Math.max(0, idx - 1)].id);
  } else {
    renderTabsBar();
  }
}

function renderTabsBar() {
  const bar = document.getElementById("term-tabs");
  if (!bar) return;
  bar.innerHTML = "";
  for (const t of tabs) {
    const btn = document.createElement("button");
    btn.className = `term-tab-btn ${t.id === activeTabId ? "active" : ""}`;
    btn.innerHTML = `<span>${t.title}</span>${tabs.length > 1 ? `<span class="term-tab-close" title="Kapat">×</span>` : ""}`;
    btn.onclick = (e) => {
      if (e.target.classList.contains("term-tab-close")) {
        e.stopPropagation();
        closeTab(t.id);
      } else {
        switchTab(t.id);
      }
    };
    bar.appendChild(btn);
  }
}

export function runTermCommand(rawCmd) {
  const cmd = (rawCmd || "").trim();
  if (!cmd) return;
  let tab = tabs.find((t) => t.id === activeTabId);
  if (!tab || tab.ws?.readyState !== WebSocket.OPEN) {
    tab = createTerminalTab(getInitialCwd());
    tab.ws.addEventListener("open", () => {
      tab.ws.send(`${cmd}\r`);
      tab.term?.focus();
    }, { once: true });
    return;
  }
  tab.ws.send(`${cmd}\r`);
  tab.term?.focus();
}

export function syncAccountTermCwd() {
  // Close existing account PTY tabs and open a fresh session for the newly selected account
  while (tabs.length > 0) {
    const t = tabs.pop();
    try { t.ws?.close(); } catch {}
    try { t.term?.dispose(); } catch {}
    t.pane.remove();
  }
  activeTabId = null;
  const win = document.getElementById("win-terminal");
  if (win && win.style.display !== "none") {
    createTerminalTab(getInitialCwd());
  }
}
