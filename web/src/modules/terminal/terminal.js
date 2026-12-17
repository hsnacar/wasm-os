// ============================================================
// Module: Terminal Emulator
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { apiUrl } from "../../core/api.js";
import { userProfile, saveProfile, runtime, escapeHtml, getActiveAccountId } from "../../core/state.js";

function getAccountTermCwd() {
  const map = userProfile.session.terminalCwdByAccount || {};
  return map[getActiveAccountId()] || "/";
}

let termCwd = getAccountTermCwd();
const termHistory = Array.isArray(userProfile.session.terminal.history) ? [...userProfile.session.terminal.history] : [];
let termHistIdx = -1;

export function syncAccountTermCwd() {
  termCwd = getAccountTermCwd();
  renderTermPrompt(true);
}

export function initTerminalModule() {
  const body = `
    <div class="term-quickbar">
      <button class="term-chip" data-cmd="ls -la">ls -la</button>
      <button class="term-chip" data-cmd="uname -a">uname -a</button>
      <button class="term-chip" data-cmd="df -h">df -h</button>
      <button class="term-chip" data-cmd="ps aux">ps aux</button>
      <button class="term-chip" data-cmd="clear">clear</button>
    </div>
    <div id="term-output" class="term-output"></div>
    <div class="term-input-row">
      <span id="term-prompt" class="term-prompt"><span class="omz-arrow ok">➜</span> <span class="omz-dir">/</span></span>
      <input id="term-input" class="term-input" type="text" autocomplete="off" spellcheck="false" placeholder="komut yazın (Tab: tamamla, ↑↓: geçmiş)..." />
    </div>
  `;

  createOsWindow({
    id: "win-terminal",
    title: "Terminal",
    titleI18n: "terminalTitle",
    geometry: { top: 84, left: 160, width: 680, height: 460 },
    body,
    onOpen: () => setTimeout(() => document.getElementById("term-input")?.focus(), 20),
  });

  const termInput = document.getElementById("term-input");
  termInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const cmd = termInput.value;
      termInput.value = "";
      runTermCommand(cmd);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (termHistIdx + 1 < termHistory.length) {
        termHistIdx += 1;
        termInput.value = termHistory[termHistIdx];
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (termHistIdx > 0) {
        termHistIdx -= 1;
        termInput.value = termHistory[termHistIdx];
      } else {
        termHistIdx = -1;
        termInput.value = "";
      }
    } else if (e.key === "Tab") {
      e.preventDefault();
      autocompleteTerm();
    }
  });

  document.querySelectorAll(".term-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      runTermCommand(btn.dataset.cmd);
      termInput.focus();
    });
  });

  document.getElementById("term-output").addEventListener("click", () => termInput.focus());
  renderTermPrompt(true);
}

export function renderTermPrompt(ok = true) {
  const dirName = termCwd === "/" ? "/" : termCwd;
  const prompt = document.getElementById("term-prompt");
  if (prompt) {
    prompt.innerHTML = `<span class="omz-arrow ${ok ? "ok" : "err"}">➜</span> <span class="omz-dir">${dirName}</span>`;
  }
}

function appendTermEntry(html) {
  const out = document.getElementById("term-output");
  const div = document.createElement("div");
  div.className = "term-entry";
  div.innerHTML = html;
  out.appendChild(div);
  out.scrollTop = out.scrollHeight;
}

export async function runTermCommand(rawCmd) {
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
  if (!userProfile.session.terminalCwdByAccount) userProfile.session.terminalCwdByAccount = {};
  userProfile.session.terminalCwdByAccount[getActiveAccountId()] = termCwd;
  userProfile.session.terminal = { history: termHistory.slice(0, 50) };
  saveProfile();
  runtime.fileManagers.forEach((fm) => fm.refresh());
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
