// ============================================================
// Module: Office Suite (Web Office Launcher + Sheet & Doc Editors)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml, isHostAllowed, userProfile, syncProfileToServer } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { openWindow } from "../../core/windowManager.js";
import { navigateInternalBrowser } from "../browser/browser.js";
import { t } from "../../core/i18n.js";

let officeTab = "web";
let sheetRows = [
  ["Item", "Qty", "Price"],
  ["VPS Server", "1", "12"],
  ["Domain", "2", "15"],
];

function colLabel(idx) {
  let res = "";
  let c = idx + 1;
  while (c > 0) {
    c--;
    res = String.fromCharCode(65 + (c % 26)) + res;
    c = Math.floor(c / 26);
  }
  return res;
}

function evalSimpleFormula(val) {
  const s = String(val || "").trim();
  if (!s.startsWith("=")) return null;
  const m = s.match(/^=(SUM|AVG)\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/i);
  if (!m) return null;
  const fn = m[1].toUpperCase();
  const c1 = m[2].toUpperCase().charCodeAt(0) - 65;
  const r1 = parseInt(m[3], 10) - 1;
  const c2 = m[4].toUpperCase().charCodeAt(0) - 65;
  const r2 = parseInt(m[5], 10) - 1;
  let sum = 0;
  let cnt = 0;
  for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
    for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
      const num = parseFloat(sheetRows[r]?.[c]);
      if (!isNaN(num)) {
        sum += num;
        cnt++;
      }
    }
  }
  if (fn === "AVG") return cnt > 0 ? (sum / cnt).toFixed(2) : "0";
  return String(sum);
}

async function openInWebOffice(url, domainPattern) {
  try {
    const parsed = new URL(url);
    if (!isHostAllowed(parsed.hostname)) {
      userProfile.preferences.allowedHosts = userProfile.preferences.allowedHosts || [];
      const pat = domainPattern || parsed.hostname;
      if (!userProfile.preferences.allowedHosts.includes(pat)) {
        userProfile.preferences.allowedHosts.push(pat);
        await syncProfileToServer();
        showNotification(`${pat} ${t("officeHostAllowed")}`, "info");
      }
    }
  } catch {}
  openWindow("win-browser");
  navigateInternalBrowser(url);
}

function renderSheetGrid() {
  const table = document.getElementById("office-sheet-grid");
  const statsEl = document.getElementById("office-sheet-stats");
  if (!table) return;

  const maxCols = Math.max(4, ...sheetRows.map((r) => r.length));
  for (const r of sheetRows) {
    while (r.length < maxCols) r.push("");
  }

  let html = `<thead><tr><th style="width:36px;text-align:center;">#</th>`;
  for (let c = 0; c < maxCols; c++) {
    html += `<th style="min-width:95px;text-align:center;">${colLabel(c)}</th>`;
  }
  html += `</tr></thead><tbody>`;

  for (let r = 0; r < sheetRows.length; r++) {
    html += `<tr><td style="text-align:center;color:var(--muted);font-size:11px;">${r + 1}</td>`;
    for (let c = 0; c < maxCols; c++) {
      const raw = sheetRows[r][c] ?? "";
      const formulaVal = evalSimpleFormula(raw);
      const titleAttr = formulaVal !== null ? ` title="= ${escapeHtml(formulaVal)}"` : "";
      html += `<td style="padding:2px;"><input class="modal-input office-cell" data-r="${r}" data-c="${c}" value="${escapeHtml(raw)}"${titleAttr} style="width:100%;padding:3px 6px;font-size:12px;border-radius:4px;" /></td>`;
    }
    html += `</tr>`;
  }
  html += `</tbody>`;
  table.innerHTML = html;

  table.querySelectorAll(".office-cell").forEach((inp) => {
    inp.addEventListener("input", () => {
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);
      sheetRows[r][c] = inp.value;
      const fv = evalSimpleFormula(inp.value);
      const fEl = document.getElementById("office-formula-preview");
      if (fEl) fEl.textContent = fv !== null ? `${colLabel(c)}${r + 1} = ${fv}` : "";
    });
    inp.addEventListener("focus", () => {
      const r = Number(inp.dataset.r);
      const c = Number(inp.dataset.c);
      const fv = evalSimpleFormula(inp.value);
      const fEl = document.getElementById("office-formula-preview");
      if (fEl) fEl.textContent = fv !== null ? `${colLabel(c)}${r + 1} = ${fv}` : "";
    });
  });

  if (statsEl) {
    statsEl.textContent = `${sheetRows.length} × ${maxCols}`;
  }
}

function switchOfficeTab(tab) {
  officeTab = tab;
  document.querySelectorAll("[data-officetab]").forEach((b) => b.classList.toggle("active", b.dataset.officetab === tab));
  const pw = document.getElementById("office-pane-web");
  const ps = document.getElementById("office-pane-sheet");
  const pd = document.getElementById("office-pane-doc");
  if (pw) pw.style.display = tab === "web" ? "flex" : "none";
  if (ps) ps.style.display = tab === "sheet" ? "flex" : "none";
  if (pd) pd.style.display = tab === "doc" ? "flex" : "none";
}

function updateDocStats() {
  const ed = document.getElementById("office-doc-editor");
  const st = document.getElementById("office-doc-stats");
  if (!ed || !st) return;
  const txt = ed.value.trim();
  const words = txt ? txt.split(/\s+/).length : 0;
  const chars = ed.value.length;
  st.textContent = `${words} ${t("officeWords")} • ${chars} ${t("officeChars")}`;
}

export function initOfficeModule() {
  const toolbar = createToolbar({
    groups: [
      {
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: t("officeTabWeb"), dataset: { officetab: "web", i18n: "officeTabWeb" } },
          { type: "button", className: "tab", text: t("officeTabSheet"), dataset: { officetab: "sheet", i18n: "officeTabSheet" } },
          { type: "button", className: "tab", text: t("officeTabDoc"), dataset: { officetab: "doc", i18n: "officeTabDoc" } },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;gap:10px;padding:12px;height:100%;overflow:auto;">
      <!-- Web Office Launcher -->
      <div id="office-pane-web" style="display:flex;flex-direction:column;gap:10px;">
        <p class="subtitle" style="margin:0;" data-i18n="officeWebDesc">${t("officeWebDesc")}</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;">
          <div class="monitor-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
            <div>
              <strong>📄 Google Docs / Sheets</strong>
              <div class="subtitle-inline" style="margin-top:4px;" data-i18n="officeGoogleDesc">${t("officeGoogleDesc")}</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-primary btn-sm office-web-btn" data-url="https://docs.google.com" data-pattern="*.google.com" type="button">Docs</button>
              <button class="btn btn-sm office-web-btn" data-url="https://sheets.google.com" data-pattern="*.google.com" type="button">Sheets</button>
              <button class="btn btn-sm office-web-btn" data-url="https://slides.google.com" data-pattern="*.google.com" type="button">Slides</button>
            </div>
          </div>

          <div class="monitor-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
            <div>
              <strong>📊 Microsoft 365 Online</strong>
              <div class="subtitle-inline" style="margin-top:4px;" data-i18n="officeMsDesc">${t("officeMsDesc")}</div>
            </div>
            <div>
              <button class="btn btn-primary btn-sm office-web-btn" data-url="https://www.office.com" data-pattern="*.office.com" type="button" data-i18n="officeOpenBtn">${t("officeOpenBtn")}</button>
            </div>
          </div>

          <div class="monitor-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
            <div>
              <strong>🔐 CryptPad (Open Source)</strong>
              <div class="subtitle-inline" style="margin-top:4px;" data-i18n="officeCryptDesc">${t("officeCryptDesc")}</div>
            </div>
            <div>
              <button class="btn btn-primary btn-sm office-web-btn" data-url="https://cryptpad.fr" data-pattern="*.cryptpad.fr" type="button" data-i18n="officeOpenBtn">${t("officeOpenBtn")}</button>
            </div>
          </div>
        </div>

        <div class="monitor-card">
          <label class="field-label" for="office-custom-url" data-i18n="officeCustomLabel">${t("officeCustomLabel")}</label>
          <div style="display:flex;gap:8px;">
            <input id="office-custom-url" class="modal-input" type="text" placeholder="https://office.yourdomain.com" style="flex:1;" />
            <button id="btn-office-custom-open" class="btn btn-sm" type="button" data-i18n="officeOpenBtn">${t("officeOpenBtn")}</button>
          </div>
        </div>
      </div>

      <!-- Spreadsheet Editor (.csv / .tsv / .xlsx) -->
      <div id="office-pane-sheet" style="display:none;flex-direction:column;gap:8px;flex:1;min-height:0;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <input id="office-sheet-path" class="modal-input" type="text" value="tablo.xlsx" style="flex:1;min-width:160px;" />
          <button id="btn-sheet-open" class="btn btn-sm" type="button" data-i18n="loadBtn">${t("loadBtn")}</button>
          <button id="btn-sheet-save" class="btn btn-primary btn-sm" type="button" data-i18n="saveBtn">${t("saveBtn")}</button>
          <button id="btn-sheet-add-row" class="btn btn-sm" type="button" data-i18n="officeAddRow">${t("officeAddRow")}</button>
          <button id="btn-sheet-add-col" class="btn btn-sm" type="button" data-i18n="officeAddCol">${t("officeAddCol")}</button>
        </div>
        <div class="monitor-card" style="padding:0;flex:1;overflow:auto;">
          <table id="office-sheet-grid" class="file-table" style="font-size:12px;"></table>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);">
          <span id="office-formula-preview"></span>
          <span id="office-sheet-stats"></span>
        </div>
      </div>

      <!-- Document Editor (.docx / .md / .txt) -->
      <div id="office-pane-doc" style="display:none;flex-direction:column;gap:8px;flex:1;min-height:0;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <input id="office-doc-path" class="modal-input" type="text" value="belge.docx" style="flex:1;min-width:160px;" />
          <button id="btn-doc-open" class="btn btn-sm" type="button" data-i18n="loadBtn">${t("loadBtn")}</button>
          <button id="btn-doc-save" class="btn btn-primary btn-sm" type="button" data-i18n="saveBtn">${t("saveBtn")}</button>
        </div>
        <textarea id="office-doc-editor" class="modal-input" style="flex:1;min-height:260px;resize:none;font-family:inherit;line-height:1.6;padding:12px;" placeholder="..."></textarea>
        <div style="display:flex;justify-content:flex-end;font-size:11.5px;color:var(--muted);">
          <span id="office-doc-stats"></span>
        </div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-office",
    title: "Ofis (Belge & Tablo)",
    titleI18n: "officeTitle",
    geometry: { top: 68, left: 210, width: 740, height: 500 },
    toolbar,
    body,
    onOpen: () => {
      renderSheetGrid();
      updateDocStats();
    },
  });

  document.querySelectorAll("[data-officetab]").forEach((btn) => {
    btn.addEventListener("click", () => switchOfficeTab(btn.dataset.officetab));
  });

  document.querySelectorAll(".office-web-btn").forEach((btn) => {
    btn.addEventListener("click", () => openInWebOffice(btn.dataset.url, btn.dataset.pattern));
  });

  document.getElementById("btn-office-custom-open")?.addEventListener("click", () => {
    const raw = document.getElementById("office-custom-url")?.value.trim() || "";
    if (!raw) return;
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    openInWebOffice(url);
  });

  document.getElementById("btn-sheet-add-row")?.addEventListener("click", () => {
    const cols = sheetRows[0]?.length || 4;
    sheetRows.push(new Array(cols).fill(""));
    renderSheetGrid();
  });

  document.getElementById("btn-sheet-add-col")?.addEventListener("click", () => {
    for (const r of sheetRows) r.push("");
    renderSheetGrid();
  });

  document.getElementById("btn-sheet-open")?.addEventListener("click", async () => {
    const p = document.getElementById("office-sheet-path")?.value.trim();
    if (p) await openOfficeFile(p);
  });

  document.getElementById("btn-sheet-save")?.addEventListener("click", async () => {
    const p = document.getElementById("office-sheet-path")?.value.trim();
    if (!p) return;
    const res = await fetch(apiUrl("/api/office/save"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ path: p, kind: "sheet", rows: sheetRows }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) showNotification(out.error || t("officeSaveErr"), "error");
    else showNotification(`${p} ${t("savedTag")}`, "success");
  });

  document.getElementById("btn-doc-open")?.addEventListener("click", async () => {
    const p = document.getElementById("office-doc-path")?.value.trim();
    if (p) await openOfficeFile(p);
  });

  document.getElementById("btn-doc-save")?.addEventListener("click", async () => {
    const p = document.getElementById("office-doc-path")?.value.trim();
    const content = document.getElementById("office-doc-editor")?.value ?? "";
    if (!p) return;
    const res = await fetch(apiUrl("/api/office/save"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ path: p, kind: "doc", content }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) showNotification(out.error || t("officeSaveErr"), "error");
    else showNotification(`${p} ${t("savedTag")}`, "success");
  });

  document.getElementById("office-doc-editor")?.addEventListener("input", updateDocStats);
  renderSheetGrid();
  updateDocStats();
}

export async function openOfficeFile(path) {
  openWindow("win-office");
  const res = await fetch(apiUrl(`/api/office/open?path=${encodeURIComponent(path)}`), { headers: apiHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showNotification(data.error || t("officeOpenErr"), "error");
    return;
  }
  if (data.kind === "sheet") {
    sheetRows = Array.isArray(data.rows) && data.rows.length > 0 ? data.rows : [[""]];
    const pEl = document.getElementById("office-sheet-path");
    if (pEl) pEl.value = path;
    switchOfficeTab("sheet");
    renderSheetGrid();
  } else {
    const pEl = document.getElementById("office-doc-path");
    const ed = document.getElementById("office-doc-editor");
    if (pEl) pEl.value = path;
    if (ed) ed.value = data.content || "";
    switchOfficeTab("doc");
    updateDocStats();
  }
}
