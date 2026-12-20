// ============================================================
// Module: Database Explorer (PostgreSQL, MongoDB, Redis, SQLite + Tabulator)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiJson } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { escapeHtml, saveDbConnectionsState } from "../../core/state.js";
import { bindStrictIntInput } from "../../core/validate.js";

const DB_CONNS_KEY = "wasmos_db_connections_v1";

const DEFAULT_PORTS = {
  postgres: 5432,
  mongodb: 27017,
  redis: 6379,
  sqlite: 0,
};

const DEFAULT_QUERIES = {
  postgres: "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') LIMIT 50;",
  mongodb: "{}",
  redis: "INFO server",
  sqlite: "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name;",
};

let dbConnections = loadDbConnections();
let activeConnId = dbConnections[0]?.id || "";
let dbEditor = null;
let tabulatorTable = null;
let lastResult = { columns: [], rows: [], documents: null };
let showJsonDocs = false;

function loadDbConnections() {
  try {
    const raw = localStorage.getItem(DB_CONNS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) return arr;
    }
  } catch {}
  return [
    {
      id: "db-local-pg",
      name: "Local PostgreSQL",
      type: "postgres",
      host: "127.0.0.1",
      port: 5432,
      user: "postgres",
      password: "",
      database: "postgres",
      connectionString: "",
    },
    {
      id: "db-local-mongo",
      name: "Local MongoDB",
      type: "mongodb",
      host: "127.0.0.1",
      port: 27017,
      user: "",
      password: "",
      database: "admin",
      connectionString: "",
    },
    {
      id: "db-local-redis",
      name: "Local Redis",
      type: "redis",
      host: "127.0.0.1",
      port: 6379,
      user: "",
      password: "",
      database: "0",
      connectionString: "",
    },
  ];
}

function saveDbConnections() {
  saveDbConnectionsState(dbConnections);
}

export function reloadDbConnectionsFromStorage() {
  dbConnections = loadDbConnections();
  activeConnId = dbConnections[0]?.id || "";
  renderConnSelect();
  if (dbConnections[0]) populateForm(dbConnections[0]);
}

function getFormConfig() {
  return {
    type: document.getElementById("db-type").value,
    connectionString: document.getElementById("db-uri").value.trim(),
    host: document.getElementById("db-host").value.trim(),
    port: Number(document.getElementById("db-port").value) || 0,
    user: document.getElementById("db-user").value.trim(),
    password: document.getElementById("db-pass").value,
    database: document.getElementById("db-database").value.trim(),
  };
}

function populateForm(conn) {
  if (!conn) return;
  document.getElementById("db-name").value = conn.name || "";
  document.getElementById("db-type").value = conn.type || "postgres";
  document.getElementById("db-uri").value = conn.connectionString || "";
  document.getElementById("db-host").value = conn.host || "127.0.0.1";
  document.getElementById("db-port").value = conn.port || DEFAULT_PORTS[conn.type] || "";
  document.getElementById("db-user").value = conn.user || "";
  document.getElementById("db-pass").value = conn.password || "";
  document.getElementById("db-database").value = conn.database || "";
  syncDbTypeUI();
}

function renderConnSelect() {
  const sel = document.getElementById("db-conn-select");
  if (!sel) return;
  sel.innerHTML = "";
  for (const c of dbConnections) {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = `[${c.type.toUpperCase()}] ${c.name}`;
    sel.appendChild(opt);
  }
  if (activeConnId && dbConnections.some((c) => c.id === activeConnId)) {
    sel.value = activeConnId;
  } else if (dbConnections.length > 0) {
    activeConnId = dbConnections[0].id;
    sel.value = activeConnId;
  }
}

function syncDbTypeUI() {
  const tp = document.getElementById("db-type").value;
  const mongoBar = document.getElementById("db-mongo-bar");
  const hostRow = document.getElementById("db-host-row");
  const authRow = document.getElementById("db-auth-row");
  const portInput = document.getElementById("db-port");

  if (mongoBar) mongoBar.style.display = tp === "mongodb" ? "flex" : "none";
  if (hostRow) hostRow.style.display = tp === "sqlite" ? "none" : "grid";
  if (authRow) authRow.style.display = tp === "sqlite" ? "none" : "grid";
  if (portInput && !portInput.value && DEFAULT_PORTS[tp]) {
    portInput.value = DEFAULT_PORTS[tp];
  }
  if (dbEditor) {
    const mode = tp === "mongodb" ? "application/json" : tp === "redis" ? "text/plain" : "text/x-sql";
    dbEditor.setOption("mode", mode);
    if (!dbEditor.getValue().trim() || Object.values(DEFAULT_QUERIES).includes(dbEditor.getValue().trim())) {
      dbEditor.setValue(DEFAULT_QUERIES[tp] || "");
    }
  }
}

export function initDatabaseModule() {
  const toolbar = createToolbar({
    groups: [
      {
        items: [
          { type: "select", id: "db-conn-select", className: "modal-input", style: "width:210px;padding:4px 8px;" },
          { type: "button", id: "btn-db-connect", className: "btn btn-sm btn-primary", text: "Bağlan", i18n: "dbConnectBtn", onClick: connectAndLoadSchema },
          { type: "button", id: "btn-db-new", className: "btn btn-sm", text: "+ Yeni", i18n: "dbNewBtn", onClick: newConnectionForm },
          { type: "button", id: "btn-db-del", className: "btn btn-sm", text: "Sil", i18n: "deleteBtn", onClick: deleteActiveConnection },
        ],
      },
      {
        items: [
          { type: "span", id: "db-status-pill", className: "perm-badge", text: "-" },
          { type: "button", id: "btn-db-toggle-form", className: "btn btn-sm", text: "⚙ Ayarlar", i18n: "dbConnSettingsBtn", onClick: toggleConnForm },
        ],
      },
    ],
  });

  const body = `
    <div class="db-layout">
      <aside class="db-sidebar">
        <div id="db-conn-form" class="db-conn-form" style="display:none;">
          <div class="sidebar-title" data-i18n="dbConnConfigTitle">Bağlantı Ayarları</div>
          <input id="db-name" class="modal-input" type="text" placeholder="Bağlantı Adı" />
          <select id="db-type" class="modal-input">
            <option value="postgres">PostgreSQL</option>
            <option value="mongodb">MongoDB</option>
            <option value="redis">Redis</option>
            <option value="sqlite">SQLite (Dosya)</option>
          </select>
          <input id="db-uri" class="modal-input" type="text" placeholder="URI (opsiyonel: postgres://, mongodb://)" />
          <div id="db-host-row" style="display:grid;grid-template-columns:1.5fr 0.8fr;gap:6px;">
            <input id="db-host" class="modal-input" type="text" placeholder="127.0.0.1" value="127.0.0.1" />
            <input id="db-port" class="modal-input" type="number" placeholder="5432" value="5432" />
          </div>
          <div id="db-auth-row" style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <input id="db-user" class="modal-input" type="text" placeholder="Kullanıcı" />
            <input id="db-pass" class="modal-input" type="password" placeholder="Şifre" />
          </div>
          <input id="db-database" class="modal-input" type="text" placeholder="Veritabanı / Dosya Yolu" />
          <div style="display:flex;gap:6px;">
            <button id="btn-db-test" class="btn btn-sm" style="flex:1;" data-i18n="dbTestBtn">Test Et</button>
            <button id="btn-db-save" class="btn btn-sm btn-primary" style="flex:1;" data-i18n="dbSaveConnectBtn">Kaydet</button>
          </div>
          <div id="db-conn-msg" class="subtitle-inline" style="min-height:14px;"></div>
        </div>

        <div class="db-schema-wrap">
          <div class="sidebar-title" style="display:flex;justify-content:space-between;align-items:center;">
            <span data-i18n="dbSchemaTitle">Tablolar / Koleksiyonlar</span>
            <button id="btn-db-refresh-schema" class="btn btn-sm" style="padding:1px 6px;">↻</button>
          </div>
          <div id="db-schema-list" class="db-schema-list">
            <div class="empty" data-i18n="dbNoSchema">Bağlanmak için yukarıdan "Bağlan"a tıklayın.</div>
          </div>
        </div>
      </aside>

      <section class="db-main">
        <div id="db-mongo-bar" class="db-mongo-bar" style="display:none;">
          <span class="subtitle-inline" data-i18n="dbCollectionLabel">Koleksiyon:</span>
          <input id="db-mongo-coll" class="modal-input" type="text" placeholder="users" style="width:170px;padding:4px 8px;" />
          <select id="db-mongo-action" class="modal-input" style="width:130px;padding:4px 8px;">
            <option value="find">find ({filter})</option>
            <option value="aggregate">aggregate ([...])</option>
            <option value="count">count ({filter})</option>
            <option value="insertOne">insertOne ({doc})</option>
            <option value="deleteOne">deleteOne ({filter})</option>
          </select>
        </div>

        <div class="db-editor-wrap">
          <textarea id="db-query-textarea"></textarea>
        </div>

        <div class="db-action-bar">
          <div style="display:flex;gap:6px;align-items:center;">
            <button id="btn-db-run" class="btn btn-sm btn-primary" data-i18n="dbRunBtn">▶ Çalıştır</button>
            <button id="btn-db-format" class="btn btn-sm">{} Format</button>
            <button id="btn-db-json-toggle" class="btn btn-sm" data-i18n="dbViewToggleBtn">Tablo / JSON</button>
            <button id="btn-db-csv" class="btn btn-sm">CSV</button>
            <button id="btn-db-json" class="btn btn-sm">JSON</button>
          </div>
          <span id="db-query-meta" class="subtitle-inline">-</span>
        </div>

        <div id="db-result-wrap" class="db-result-wrap">
          <div id="db-result-table"></div>
          <pre id="db-result-json" class="db-result-json" style="display:none;"></pre>
        </div>
      </section>
    </div>
  `;

  createOsWindow({
    id: "win-database",
    title: "Database Explorer",
    titleI18n: "dbTitle",
    geometry: { top: 44, left: 110, width: 940, height: 580 },
    toolbar,
    body,
    onOpen: () => {
      if (!dbEditor && window.CodeMirror) {
        const ta = document.getElementById("db-query-textarea");
        dbEditor = window.CodeMirror.fromTextArea(ta, {
          lineNumbers: true,
          theme: "material-darker",
          mode: "text/x-sql",
          matchBrackets: true,
          tabSize: 2,
          extraKeys: {
            "Cmd-Enter": () => runDbQuery(),
            "Ctrl-Enter": () => runDbQuery(),
          },
        });
        dbEditor.setSize("100%", "140px");
        syncDbTypeUI();
      } else {
        dbEditor?.refresh();
      }
    },
  });

  renderConnSelect();
  populateForm(dbConnections.find((c) => c.id === activeConnId) || dbConnections[0]);

  document.getElementById("db-conn-select").onchange = (e) => {
    activeConnId = e.target.value;
    const found = dbConnections.find((c) => c.id === activeConnId);
    if (found) populateForm(found);
    const pill = document.getElementById("db-status-pill");
    if (pill) {
      pill.textContent = "-";
      pill.style.color = "";
    }
    const msg = document.getElementById("db-conn-msg");
    if (msg) msg.textContent = "";
    const schemaList = document.getElementById("db-schema-list");
    if (schemaList) schemaList.innerHTML = `<div class="empty">${t("dbNoSchema")}</div>`;
  };

  document.getElementById("db-type").onchange = () => {
    const tp = document.getElementById("db-type").value;
    document.getElementById("db-port").value = DEFAULT_PORTS[tp] || "";
    syncDbTypeUI();
  };
  bindStrictIntInput(document.getElementById("db-port"), { min: 0, max: 65535, allowEmpty: true, label: "Veritabanı Portu" });

  document.getElementById("db-uri").oninput = (e) => {
    const raw = e.target.value.trim();
    if (!raw) return;
    try {
      const u = new URL(raw);
      const dbFromPath = u.pathname.replace(/^\/+/, "").split("/")[0];
      if (dbFromPath) document.getElementById("db-database").value = decodeURIComponent(dbFromPath);
      if (raw.startsWith("mongodb")) document.getElementById("db-type").value = "mongodb";
      else if (raw.startsWith("postgres")) document.getElementById("db-type").value = "postgres";
      else if (raw.startsWith("redis")) document.getElementById("db-type").value = "redis";
      syncDbTypeUI();
    } catch {}
  };

  document.getElementById("btn-db-test").onclick = testDbConnection;
  document.getElementById("btn-db-save").onclick = saveCurrentConnection;
  document.getElementById("btn-db-refresh-schema").onclick = connectAndLoadSchema;
  document.getElementById("btn-db-run").onclick = runDbQuery;
  document.getElementById("btn-db-format").onclick = formatDbQuery;
  document.getElementById("btn-db-json-toggle").onclick = toggleResultView;
  document.getElementById("btn-db-csv").onclick = () => exportResults("csv");
  document.getElementById("btn-db-json").onclick = () => exportResults("json");
}

function toggleConnForm() {
  const form = document.getElementById("db-conn-form");
  if (!form) return;
  form.style.display = form.style.display === "none" ? "flex" : "none";
}

function newConnectionForm() {
  activeConnId = "";
  const sel = document.getElementById("db-conn-select");
  if (sel) sel.value = "";
  const pill = document.getElementById("db-status-pill");
  if (pill) {
    pill.textContent = "-";
    pill.style.color = "";
  }
  const msg = document.getElementById("db-conn-msg");
  if (msg) msg.textContent = "";
  const form = document.getElementById("db-conn-form");
  if (form) form.style.display = "flex";
  document.getElementById("db-name").value = "Yeni Bağlantı";
  document.getElementById("db-type").value = "postgres";
  document.getElementById("db-uri").value = "";
  document.getElementById("db-host").value = "127.0.0.1";
  document.getElementById("db-port").value = "5432";
  document.getElementById("db-user").value = "";
  document.getElementById("db-pass").value = "";
  document.getElementById("db-database").value = "";
  syncDbTypeUI();
}

function deleteActiveConnection() {
  if (!activeConnId || dbConnections.length <= 1) return;
  dbConnections = dbConnections.filter((c) => c.id !== activeConnId);
  activeConnId = dbConnections[0]?.id || "";
  saveDbConnections();
  renderConnSelect();
  if (dbConnections[0]) populateForm(dbConnections[0]);
}

function saveCurrentConnection() {
  const cfg = getFormConfig();
  const name = document.getElementById("db-name").value.trim() || `${cfg.type.toUpperCase()} (${cfg.host || cfg.database || "db"})`;
  let existing = dbConnections.find((c) => c.id === activeConnId);
  if (existing) {
    Object.assign(existing, { name, ...cfg });
  } else {
    existing = { id: `db-${Date.now()}`, name, ...cfg };
    dbConnections.push(existing);
    activeConnId = existing.id;
  }
  saveDbConnections();
  renderConnSelect();
  connectAndLoadSchema();
}

async function testDbConnection() {
  const msg = document.getElementById("db-conn-msg");
  const pill = document.getElementById("db-status-pill");
  msg.textContent = t("loading");
  msg.style.color = "#8b949e";
  const { ok, data } = await apiJson("/api/db/test", getFormConfig());
  if (!ok) {
    msg.textContent = data.error || "Connection failed";
    msg.style.color = "#f85149";
    if (pill) {
      pill.textContent = "ERROR";
      pill.style.color = "#f85149";
    }
    return;
  }
  msg.textContent = `✓ ${data.version} (${data.latencyMs} ms)`;
  msg.style.color = "#3fb950";
  if (pill) {
    pill.textContent = data.version.split(" ").slice(0, 2).join(" ");
    pill.style.color = "#3fb950";
  }
}

async function connectAndLoadSchema() {
  await testDbConnection();
  const list = document.getElementById("db-schema-list");
  list.innerHTML = `<div class="empty">${t("loading")}</div>`;
  const cfg = getFormConfig();
  const { ok, data } = await apiJson("/api/db/schema", cfg);
  if (!ok) {
    list.innerHTML = `<div class="empty" style="color:#f85149;">${escapeHtml(data.error || "Failed")}</div>`;
    return;
  }
  if (data.activeDatabase && !cfg.database) {
    document.getElementById("db-database").value = data.activeDatabase;
  }
  const items = data.items || [];
  if (items.length === 0) {
    list.innerHTML = `<div class="empty">-</div>`;
    return;
  }
  list.innerHTML = "";
  for (const it of items) {
    const btn = document.createElement("button");
    btn.className = "db-schema-item";
    const prefix = it.kind === "collection" ? "🍃" : it.kind === "view" ? "👁" : cfg.type === "redis" ? "🔑" : "▦";
    btn.innerHTML = `<span>${prefix} ${escapeHtml(it.name)}</span><span class="subtitle-inline">${escapeHtml(it.kind || it.schema || "")}</span>`;
    btn.onclick = () => {
      if (cfg.type === "mongodb") {
        document.getElementById("db-mongo-coll").value = it.name;
        document.getElementById("db-mongo-action").value = "find";
        if (dbEditor) dbEditor.setValue("{}");
        runDbQuery();
      } else if (cfg.type === "redis") {
        const cmd = it.kind === "hash" ? `HGETALL ${it.name}` : it.kind === "list" ? `LRANGE ${it.name} 0 50` : `GET ${it.name}`;
        if (dbEditor) dbEditor.setValue(cmd);
        runDbQuery();
      } else {
        const tbl = it.schema && it.schema !== "main" && it.schema !== "public" ? `"${it.schema}"."${it.name}"` : `"${it.name}"`;
        if (dbEditor) dbEditor.setValue(`SELECT * FROM ${tbl} LIMIT 100;`);
        runDbQuery();
      }
    };
    list.appendChild(btn);
  }
}

async function runDbQuery() {
  const cfg = getFormConfig();
  cfg.query = dbEditor ? dbEditor.getValue() : "";
  cfg.collection = document.getElementById("db-mongo-coll").value.trim();
  cfg.action = document.getElementById("db-mongo-action").value;

  const meta = document.getElementById("db-query-meta");
  meta.textContent = t("loading");
  meta.style.color = "#8b949e";

  const { ok, data } = await apiJson("/api/db/query", cfg);
  if (!ok) {
    meta.textContent = data.error || "Query failed";
    meta.style.color = "#f85149";
    return;
  }

  lastResult = {
    columns: data.columns || [],
    rows: data.rows || [],
    documents: data.documents || null,
  };
  meta.textContent = `${data.rowCount ?? 0} ${t("dbRowsLabel")} • ${data.durationMs ?? 0} ms`;
  meta.style.color = "#3fb950";
  renderResultTable();
}

function renderResultTable() {
  const tableEl = document.getElementById("db-result-table");
  const jsonEl = document.getElementById("db-result-json");
  if (showJsonDocs) {
    tableEl.style.display = "none";
    jsonEl.style.display = "block";
    jsonEl.textContent = JSON.stringify(lastResult.documents || lastResult.rows, null, 2);
    return;
  }
  jsonEl.style.display = "none";
  tableEl.style.display = "block";

  if (tabulatorTable) {
    tabulatorTable.destroy();
    tabulatorTable = null;
  }
  if (!window.Tabulator) {
    tableEl.innerHTML = `<pre style="padding:10px;">${escapeHtml(JSON.stringify(lastResult.rows, null, 2))}</pre>`;
    return;
  }
  const cols = (lastResult.columns || []).map((c) => ({
    title: c,
    field: c,
    headerFilter: "input",
    minWidth: 110,
    formatter: (cell) => {
      const v = cell.getValue();
      if (v === null || v === undefined) return `<span style="color:#6e7681;">NULL</span>`;
      return escapeHtml(typeof v === "object" ? JSON.stringify(v) : String(v));
    },
  }));
  tabulatorTable = new window.Tabulator(tableEl, {
    data: lastResult.rows || [],
    columns: cols,
    layout: "fitDataFill",
    height: "100%",
    pagination: true,
    paginationSize: 50,
    placeholder: "-",
  });
}

function toggleResultView() {
  showJsonDocs = !showJsonDocs;
  renderResultTable();
}

function formatDbQuery() {
  if (!dbEditor) return;
  const val = dbEditor.getValue().trim();
  if (!val) return;
  try {
    if (val.startsWith("{") || val.startsWith("[")) {
      dbEditor.setValue(JSON.stringify(JSON.parse(val), null, 2));
    }
  } catch {}
}

function exportResults(fmt) {
  if (!lastResult.rows || lastResult.rows.length === 0) return;
  if (fmt === "csv" && tabulatorTable) {
    tabulatorTable.download("csv", "wasmos-query.csv");
    return;
  }
  const blob = new Blob([JSON.stringify(lastResult.documents || lastResult.rows, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "wasmos-query.json";
  a.click();
  URL.revokeObjectURL(a.href);
}
