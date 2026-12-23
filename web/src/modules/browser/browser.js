// ============================================================
// Module: Internal Web Browser (Proxy, Responsive, Eruda DevTools, JSON Viewer)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { isHostAllowed, syncProfileToServer } from "../../core/state.js";

let devtoolsEnabled = false;
let currentViewport = "100%";

export function initBrowserModule() {
  const toolbar = createToolbar({
    extraClass: "browser-nav",
    groups: [
      {
        flex: "1",
        items: [
          { type: "button", id: "br-back", className: "btn btn-sm", text: "◀", title: "Geri", onClick: () => { try { document.getElementById("br-frame").contentWindow.history.back(); } catch {} } },
          { type: "button", id: "br-fwd", className: "btn btn-sm", text: "▶", title: "İleri", onClick: () => { try { document.getElementById("br-frame").contentWindow.history.forward(); } catch {} } },
          { type: "button", id: "br-reload", className: "btn btn-sm", text: "↻", title: "Yenile", onClick: () => navigateInternalBrowser() },
          { type: "input", id: "br-url", className: "browser-url", value: "localhost:8000", placeholder: "localhost:8000/..." },
          { type: "button", id: "br-go", className: "btn btn-primary btn-sm", text: "Git", i18n: "goBtn", onClick: () => navigateInternalBrowser() },
        ],
      },
      {
        items: [
          { type: "button", id: "br-vp-desktop", className: "btn btn-sm active", text: "🖥", title: "Desktop (100%)", onClick: () => setViewport("100%", "br-vp-desktop") },
          { type: "button", id: "br-vp-tablet", className: "btn btn-sm", text: "⬜", title: "Tablet (768px)", onClick: () => setViewport("768px", "br-vp-tablet") },
          { type: "button", id: "br-vp-mobile", className: "btn btn-sm", text: "📱", title: "Mobile (375px)", onClick: () => setViewport("375px", "br-vp-mobile") },
          { type: "button", id: "br-devtools", className: "btn btn-sm", text: "🛠", title: "Eruda DevTools", onClick: toggleDevtools },
        ],
      },
    ],
  });

  const body = `
    <div id="br-security-alert" class="browser-alert" style="display:none;"></div>
    <div id="br-stage" class="br-stage">
      <iframe id="br-frame" class="browser-frame" sandbox="allow-scripts allow-forms allow-same-origin" referrerpolicy="no-referrer" title="Internal Browser"></iframe>
    </div>
  `;

  createOsWindow({
    id: "win-browser",
    title: "Tarayıcı",
    titleI18n: "browserTitle",
    geometry: { top: 56, left: 200, width: 760, height: 520 },
    toolbar,
    body,
  });

  document.getElementById("br-url").addEventListener("keydown", (e) => {
    if (e.key === "Enter") navigateInternalBrowser();
  });

  document.getElementById("br-frame").addEventListener("load", () => {
    tryFormatJsonInFrame();
    if (devtoolsEnabled) injectErudaInFrame(true);
  });
}

function setViewport(width, btnId) {
  currentViewport = width;
  ["br-vp-desktop", "br-vp-tablet", "br-vp-mobile"].forEach((id) => {
    document.getElementById(id).classList.toggle("active", id === btnId);
  });
  const stage = document.getElementById("br-stage");
  const frame = document.getElementById("br-frame");
  if (width === "100%") {
    stage.classList.remove("device-mode");
    frame.style.width = "100%";
  } else {
    stage.classList.add("device-mode");
    frame.style.width = width;
  }
}

function toggleDevtools() {
  devtoolsEnabled = !devtoolsEnabled;
  document.getElementById("br-devtools").classList.toggle("active", devtoolsEnabled);
  const frame = document.getElementById("br-frame");
  try {
    const win = frame.contentWindow;
    if (win?.eruda) {
      if (devtoolsEnabled) win.eruda.show();
      else win.eruda.hide();
      return;
    }
  } catch {}
  if (devtoolsEnabled) injectErudaInFrame(true);
}

function injectErudaInFrame(autoShow = false) {
  const frame = document.getElementById("br-frame");
  try {
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win || !doc.body) return;
    if (win.eruda) {
      if (autoShow) win.eruda.show();
      return;
    }
    const script = doc.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/eruda@3.4.1/eruda.min.js";
    script.onload = () => {
      try {
        win.eruda?.init();
        if (autoShow) win.eruda?.show();
      } catch {}
    };
    doc.head.appendChild(script);
  } catch {}
}

function tryFormatJsonInFrame() {
  const frame = document.getElementById("br-frame");
  try {
    const doc = frame.contentDocument;
    if (!doc || !doc.body) return;
    const ct = (doc.contentType || "").toLowerCase();
    const raw = (doc.body.innerText || "").trim();
    if (!raw || (!ct.includes("json") && !ct.includes("text/plain"))) return;
    if (!(raw.startsWith("{") || raw.startsWith("["))) return;

    const parsed = JSON.parse(raw);
    doc.head.innerHTML = `<style>
      body { margin: 0; padding: 14px 18px; background: #0d1017; color: #e6edf3; font: 12.5px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; }
      details { margin-left: 16px; }
      summary { cursor: pointer; color: #7dcfff; list-style: none; }
      summary::-webkit-details-marker { display: none; }
      .k { color: #7aa2f7; }
      .s { color: #9ece6a; }
      .n { color: #ff9e64; }
      .b { color: #bb9af7; }
      .m { color: #6e7681; }
      .row { margin-left: 16px; }
    </style>`;
    doc.body.innerHTML = "";
    doc.body.appendChild(buildJsonTree(parsed, null));
  } catch {}
}

function buildJsonTree(val, key) {
  const prefix = key !== null ? `<span class="k">"${esc(key)}"</span><span class="m">: </span>` : "";
  if (val === null || typeof val !== "object") {
    const div = document.createElement("div");
    div.className = "row";
    let cls = "b";
    let repr = String(val);
    if (typeof val === "string") {
      cls = "s";
      repr = `"${esc(val)}"`;
    } else if (typeof val === "number") {
      cls = "n";
    }
    div.innerHTML = `${prefix}<span class="${cls}">${repr}</span>`;
    return div;
  }
  const isArr = Array.isArray(val);
  const entries = isArr ? val.map((v, i) => [i, v]) : Object.entries(val);
  const details = document.createElement("details");
  details.open = true;
  const summary = document.createElement("summary");
  summary.innerHTML = `${prefix}<span class="m">${isArr ? `[${entries.length}]` : `{${entries.length}}`}</span>`;
  details.appendChild(summary);
  for (const [k, v] of entries) {
    details.appendChild(buildJsonTree(v, isArr ? null : k));
  }
  return details;
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function navigateInternalBrowser(rawInput) {
  const input = (rawInput ?? document.getElementById("br-url").value).trim();
  const alertEl = document.getElementById("br-security-alert");
  alertEl.style.display = "none";
  if (!input) return;

  if (input.startsWith("/")) {
    document.getElementById("br-url").value = input;
    document.getElementById("br-frame").src = apiUrl(`/api/file?path=${encodeURIComponent(input)}`);
    return;
  }

  const match = input.match(/^(?:https?:\/\/)?(?:(?:localhost|127\.0\.0\.1):)?(\d{1,5})(\/[^\s]*)?$/i);
  if (!match) {
    const candidate = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.hostname && isHostAllowed(parsed.hostname)) {
        document.getElementById("br-url").value = parsed.href;
        await syncProfileToServer();
        document.getElementById("br-frame").src = apiUrl(`/proxy-ext?url=${encodeURIComponent(parsed.href)}`);
        return;
      }
    } catch {}
    alertEl.textContent = t("externalBlocked");
    alertEl.style.display = "block";
    return;
  }
  const port = Number(match[1]);
  if (port < 1 || port > 65535 || port === 17420 || port === 22) {
    alertEl.textContent = t("restrictedPort");
    alertEl.style.display = "block";
    return;
  }
  const subPath = match[2] || "/";
  document.getElementById("br-url").value = `localhost:${port}${subPath}`;
  document.getElementById("br-frame").src = apiUrl(`/proxy/${port}${subPath}`);
}

export async function loadListeningPorts() {
  try {
    const res = await fetch(apiUrl("/api/ports"));
    const data = await res.json();
    const portNums = (data.ports || []).map((p) => p.port);
    const hudPorts = document.getElementById("hud-ports");
    if (hudPorts) hudPorts.textContent = portNums.length ? portNums.join(", ") : "-";
  } catch {
    // ignore
  }
}
