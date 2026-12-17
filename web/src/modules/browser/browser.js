// ============================================================
// Module: Internal Web Browser (Localhost Reverse Proxy)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl } from "../../core/api.js";
import { t } from "../../core/i18n.js";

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
    ],
  });

  const body = `
    <div id="br-security-alert" class="browser-alert" style="display:none;"></div>
    <iframe id="br-frame" class="browser-frame" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" title="Internal Browser"></iframe>
  `;

  createOsWindow({
    id: "win-browser",
    title: "Tarayıcı",
    titleI18n: "browserTitle",
    geometry: { top: 56, left: 200, width: 700, height: 500 },
    toolbar,
    body,
  });

  document.getElementById("br-url").addEventListener("keydown", (e) => {
    if (e.key === "Enter") navigateInternalBrowser();
  });
}

export function navigateInternalBrowser(rawInput) {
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
