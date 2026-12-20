// ============================================================
// Module: Wasm File Inspector & Editor
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { encoder, decoder, runtime } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { getWasm, withWasmBytes, readWasmOutput, updateWasmStats } from "../../core/wasm.js";
import { openWindow } from "../../core/windowManager.js";

let currentFileBytes = null;
let currentFilePath = null;
let currentTab = "text";
let cmEditor = null;

function detectCodeMirrorMode(path) {
  const ext = (path || "").split(".").pop().toLowerCase();
  const map = {
    html: "htmlmixed",
    htm: "htmlmixed",
    xml: "xml",
    svg: "xml",
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    ts: "javascript",
    json: { name: "javascript", json: true },
    css: "css",
    scss: "css",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    env: "shell",
    conf: "shell",
    yml: "yaml",
    yaml: "yaml",
    go: "go",
    rs: "rust",
    py: "python",
    md: "markdown",
    sql: "sql",
  };
  return map[ext] || null;
}

function detectPrettierParser(path) {
  const ext = (path || "").split(".").pop().toLowerCase();
  const map = {
    html: "html",
    htm: "html",
    svg: "html",
    css: "css",
    scss: "scss",
    js: "babel",
    mjs: "babel",
    cjs: "babel",
    jsx: "babel",
    json: "json",
    yml: "yaml",
    yaml: "yaml",
    md: "markdown",
  };
  return map[ext] || null;
}

function formatCurrentCode() {
  const parser = detectPrettierParser(currentFilePath);
  if (!parser) return;
  try {
    let formatted;
    if (window.prettier && window.prettierPlugins) {
      formatted = window.prettier.format(getEditorValue(), {
        parser,
        plugins: Object.values(window.prettierPlugins),
        tabWidth: 2,
      });
    } else if (parser === "json") {
      formatted = JSON.stringify(JSON.parse(getEditorValue()), null, 2);
    } else {
      return;
    }
    setEditorValue(formatted);
    updateEditorGutterAndCursor();
  } catch (err) {
    document.getElementById("editor-dirty-state").textContent = `Format: ${err.message.split("\n")[0]}`;
    document.getElementById("editor-dirty-state").style.color = "#f85149";
  }
}

function getEditorValue() {
  return cmEditor ? cmEditor.getValue() : document.getElementById("file-editor").value;
}

function setEditorValue(val) {
  document.getElementById("file-editor").value = val;
  if (cmEditor && cmEditor.getValue() !== val) {
    cmEditor.setValue(val);
  }
}

function ensureCodeMirror() {
  if (cmEditor || !window.CodeMirror) return;
  const textarea = document.getElementById("file-editor");
  document.getElementById("editor-gutter").style.display = "none";
  cmEditor = window.CodeMirror.fromTextArea(textarea, {
    theme: "material-darker",
    lineNumbers: true,
    matchBrackets: true,
    indentUnit: 2,
    tabSize: 2,
    indentWithTabs: false,
    extraKeys: {
      "Ctrl-S": () => saveCurrentFile(),
      "Cmd-S": () => saveCurrentFile(),
      "Ctrl-F": () => {
        document.getElementById("inspector-search-bar").style.display = "flex";
        document.getElementById("btn-insp-search").classList.add("active");
        document.getElementById("wasm-search-input").focus();
      },
      "Cmd-F": () => {
        document.getElementById("inspector-search-bar").style.display = "flex";
        document.getElementById("btn-insp-search").classList.add("active");
        document.getElementById("wasm-search-input").focus();
      },
      "Shift-Alt-F": () => formatCurrentCode(),
      Tab: (cm) => cm.replaceSelection("  ", "end"),
    },
  });
  cmEditor.on("change", () => {
    textarea.value = cmEditor.getValue();
    updateEditorGutterAndCursor();
  });
  cmEditor.on("cursorActivity", updateEditorGutterAndCursor);
}

export function initInspectorModule() {
  const toolbar = createToolbar({
    id: "inspector-toolbar",
    hidden: true,
    groups: [
      {
        id: "view-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Metin", i18n: "tabText", dataset: { tab: "text" } },
          { type: "button", className: "tab", text: "Düzenle", i18n: "tabEdit", dataset: { tab: "edit" } },
          { type: "button", id: "tab-md-preview", className: "tab", text: "Önizleme", i18n: "tabPreview", hidden: true, dataset: { tab: "preview" } },
          { type: "button", className: "tab", text: "Diff", dataset: { tab: "diff" } },
          { type: "button", className: "tab", text: "Hex", i18n: "tabHex", dataset: { tab: "hex" } },
        ],
      },
      {
        items: [
          { type: "button", id: "btn-insp-info", className: "btn btn-sm", text: "ⓘ", title: "Info / SHA-256" },
          {
            type: "button",
            id: "btn-insp-search",
            className: "btn btn-sm",
            title: "Find & Replace (Cmd+F)",
          },
          { type: "button", id: "btn-format-json", className: "btn btn-sm", text: "{ } Format", hidden: true },
          { type: "button", id: "btn-save-file", className: "btn btn-primary btn-sm", text: "💾 Kaydet", i18n: "saveBtn", hidden: true },
        ],
      },
    ],
  });

  // Add search SVG icon inside #btn-insp-search
  toolbar.querySelector("#btn-insp-search").innerHTML =
    `<svg class="fs-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;

  const body = `
    <div id="inspector-empty" class="empty-state" data-i18n="inspectorEmpty">
      <p><strong>Rust / WebAssembly Dosya İnceleyici</strong></p>
      <p>Dosya Yöneticisi'nden bir dosyaya tıkladığınızda ham byte'lar Docker Linux container'dan çekilir ve tarayıcıdaki Wasm doğrusal belleğinde işlenir.</p>
    </div>
    <div id="inspector-body" style="display:none;">
      <div id="inspector-metrics" class="metrics-grid" style="display:none;">
        <div class="metric">
          <span class="label" data-i18n="metaKind">Tür (Wasm Magic-Byte)</span>
          <strong id="meta-kind">-</strong>
        </div>
        <div class="metric">
          <span class="label" data-i18n="metaStats">Boyut / Satır / Kelime</span>
          <strong id="meta-stats">-</strong>
        </div>
        <div class="metric">
          <span class="label" data-i18n="metaTime">Wasm Süresi</span>
          <strong id="meta-time" class="accent">-</strong>
        </div>
        <div class="metric metric-wide">
          <span class="label">SHA-256 (Rust/Wasm)</span>
          <code id="meta-sha" class="sha">-</code>
        </div>
      </div>

      <div id="inspector-search-bar" class="search-bar" style="display:none;">
        <input id="wasm-search-input" type="text" data-i18n-placeholder="searchPlaceholder" placeholder="Wasm belleğinde ara..." />
        <input id="wasm-replace-input" type="text" data-i18n-placeholder="replacePlaceholder" placeholder="Değiştir..." style="display:none;max-width:160px;" />
        <button id="btn-replace-all" class="btn btn-sm" style="display:none;" data-i18n="replaceAllBtn">Tümünü Değiştir</button>
        <span id="wasm-search-result" class="search-meta"></span>
      </div>

      <pre id="file-viewer" class="code-viewer"></pre>
      <div id="md-preview" class="md-preview" style="display:none;"></div>
      <div id="editor-wrap" class="editor-wrap" style="display:none;">
        <pre id="editor-gutter" class="editor-gutter">1</pre>
        <textarea id="file-editor" class="code-editor" spellcheck="false"></textarea>
      </div>
      <div id="diff-viewer" class="code-viewer diff-viewer" style="display:none;"></div>
      <div id="editor-statusbar" class="editor-statusbar">
        <span id="editor-cursor">Ln 1, Col 1</span>
        <span id="editor-lang-badge">TEXT</span>
        <span id="editor-dirty-state"></span>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-inspector",
    title: "İnceleyici",
    titleI18n: "inspectorTitle",
    titleId: "inspector-title",
    geometry: { top: 64, left: 460, width: 620, height: 500 },
    toolbar,
    body,
  });

  bindInspectorEvents();
}

function bindInspectorEvents() {
  document.querySelectorAll("#view-tabs .tab").forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  });

  document.getElementById("btn-insp-info").onclick = () => {
    const m = document.getElementById("inspector-metrics");
    const show = m.style.display === "none";
    m.style.display = show ? "grid" : "none";
    document.getElementById("btn-insp-info").classList.toggle("active", show);
  };

  document.getElementById("btn-insp-search").onclick = () => {
    const s = document.getElementById("inspector-search-bar");
    const show = s.style.display === "none";
    s.style.display = show ? "flex" : "none";
    document.getElementById("btn-insp-search").classList.toggle("active", show);
    if (show) document.getElementById("wasm-search-input").focus();
  };

  const editor = document.getElementById("file-editor");
  editor.addEventListener("input", updateEditorGutterAndCursor);
  editor.addEventListener("click", updateEditorGutterAndCursor);
  editor.addEventListener("keyup", updateEditorGutterAndCursor);
  editor.addEventListener("scroll", () => {
    document.getElementById("editor-gutter").scrollTop = editor.scrollTop;
  });

  editor.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      saveCurrentFile();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      document.getElementById("inspector-search-bar").style.display = "flex";
      document.getElementById("btn-insp-search").classList.add("active");
      document.getElementById("wasm-search-input").focus();
    } else if (e.key === "Tab") {
      e.preventDefault();
      const s = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = `${editor.value.slice(0, s)}  ${editor.value.slice(end)}`;
      editor.selectionStart = editor.selectionEnd = s + 2;
      updateEditorGutterAndCursor();
    }
  });

  document.getElementById("btn-save-file").onclick = saveCurrentFile;

  document.getElementById("btn-format-json").onclick = formatCurrentCode;

  document.getElementById("btn-replace-all").onclick = () => {
    const findStr = document.getElementById("wasm-search-input").value;
    const repStr = document.getElementById("wasm-replace-input").value;
    if (!findStr) return;
    setEditorValue(getEditorValue().split(findStr).join(repStr));
    updateEditorGutterAndCursor();
  };

  document.getElementById("wasm-search-input").addEventListener("input", (e) => {
    runWasmSearch(e.target.value);
  });
}

export async function inspectFile(path) {
  const wasm = getWasm();
  if (!wasm) return;
  const res = await fetch(apiUrl(`/api/file?path=${encodeURIComponent(path)}`), { headers: apiHeaders() });
  if (!res.ok) return;
  const buf = await res.arrayBuffer();
  currentFileBytes = new Uint8Array(buf);
  currentFilePath = path;
  const ext = (path.split(".").pop() || "TXT").toUpperCase();
  document.getElementById("editor-lang-badge").textContent = ext;
  document.getElementById("editor-dirty-state").textContent = "";
  document.getElementById("file-editor").dataset.loadedFor = "";

  openWindow("win-inspector");
  document.getElementById("inspector-empty").style.display = "none";
  document.getElementById("inspector-body").style.display = "flex";
  document.getElementById("inspector-toolbar").style.display = "flex";
  document.getElementById("inspector-title").textContent = `${path.split("/").pop()} — ${t("inspectorTitle")}`;
  document.getElementById("wasm-search-input").value = "";
  document.getElementById("wasm-search-result").textContent = "";

  const t0 = performance.now();
  const analysisJson = withWasmBytes(currentFileBytes, (ptr, len) => {
    wasm.analyze_file(ptr, len);
    return readWasmOutput();
  });
  const elapsed = (performance.now() - t0).toFixed(2);
  const meta = JSON.parse(analysisJson);
  updateWasmStats();

  document.getElementById("meta-kind").textContent = meta.kind;
  document.getElementById("meta-stats").textContent = `${meta.size} B • ${meta.lines} L • ${meta.words} W`;
  document.getElementById("meta-time").textContent = `${elapsed} ms`;
  document.getElementById("meta-sha").textContent = meta.sha256;

  const isMd = /\.(md|markdown)$/i.test(path);
  document.getElementById("tab-md-preview").style.display = isMd ? "inline-block" : "none";

  setTab(isMd ? "preview" : meta.isUtf8 ? "text" : "hex");
}

function setTab(tab) {
  currentTab = tab;
  document.querySelectorAll("#view-tabs .tab").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tab);
  });
  renderFileView();
}

function updateEditorGutterAndCursor() {
  const editor = document.getElementById("file-editor");
  const val = getEditorValue();

  if (cmEditor) {
    const cur = cmEditor.getCursor();
    document.getElementById("editor-cursor").textContent = `Ln ${cur.line + 1}, Col ${cur.ch + 1}`;
  } else {
    const gutter = document.getElementById("editor-gutter");
    const lineCount = val.split("\n").length;
    let nums = "";
    for (let i = 1; i <= lineCount; i++) nums += `${i}\n`;
    gutter.textContent = nums;
    gutter.scrollTop = editor.scrollTop;

    const before = val.slice(0, editor.selectionStart || 0);
    const lines = before.split("\n");
    document.getElementById("editor-cursor").textContent = `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;
  }

  const orig = decoder.decode(currentFileBytes || new Uint8Array());
  const dirty = val !== orig;
  document.getElementById("editor-dirty-state").textContent = dirty ? t("unsavedTag") : "";
  document.getElementById("editor-dirty-state").style.color = dirty ? "#d29922" : "#3fb950";
}

function renderDiffView() {
  const wasm = getWasm();
  if (!wasm) return;
  const diffEl = document.getElementById("diff-viewer");
  const origBytes = currentFileBytes || new Uint8Array();
  const curBytes = encoder.encode(getEditorValue());

  const p1 = wasm.alloc(origBytes.length || 1);
  const p2 = wasm.alloc(curBytes.length || 1);
  if (origBytes.length) new Uint8Array(wasm.memory.buffer, p1, origBytes.length).set(origBytes);
  if (curBytes.length) new Uint8Array(wasm.memory.buffer, p2, curBytes.length).set(curBytes);

  const t0 = performance.now();
  wasm.compute_diff(p1, origBytes.length, p2, curBytes.length);
  const diffText = readWasmOutput();
  const elapsed = (performance.now() - t0).toFixed(2);
  wasm.dealloc(p1, origBytes.length || 1);
  wasm.dealloc(p2, curBytes.length || 1);

  document.getElementById("meta-time").textContent = `${elapsed} ms (Diff)`;
  diffEl.innerHTML = "";
  for (const line of diffText.split("\n")) {
    if (!line) continue;
    const div = document.createElement("div");
    div.className = `diff-line ${line.startsWith("+ ") ? "diff-add" : line.startsWith("- ") ? "diff-del" : "diff-ctx"}`;
    div.textContent = line;
    diffEl.appendChild(div);
  }
}

function renderFileView() {
  const wasm = getWasm();
  if (!currentFileBytes || !wasm) return;
  const viewer = document.getElementById("file-viewer");
  const mdPreview = document.getElementById("md-preview");
  const editorWrap = document.getElementById("editor-wrap");
  const editor = document.getElementById("file-editor");
  const diffEl = document.getElementById("diff-viewer");
  const saveBtn = document.getElementById("btn-save-file");
  const fmtBtn = document.getElementById("btn-format-json");
  const replaceInput = document.getElementById("wasm-replace-input");
  const replaceBtn = document.getElementById("btn-replace-all");

  viewer.style.display = "none";
  mdPreview.style.display = "none";
  editorWrap.style.display = "none";
  diffEl.style.display = "none";
  saveBtn.style.display = "none";
  fmtBtn.style.display = "none";
  replaceInput.style.display = "none";
  replaceBtn.style.display = "none";

  if (currentTab === "preview") {
    mdPreview.style.display = "block";
    const src = editor.dataset.loadedFor === currentFilePath ? getEditorValue() : decoder.decode(currentFileBytes);
    if (window.marked) {
      mdPreview.innerHTML = window.marked.parse(src);
      if (window.hljs) {
        mdPreview.querySelectorAll("pre code").forEach((block) => {
          window.hljs.highlightElement(block);
        });
      }
    } else {
      mdPreview.textContent = src;
    }
    return;
  }

  if (currentTab === "edit") {
    editorWrap.style.display = "flex";
    saveBtn.style.display = "inline-block";
    replaceInput.style.display = "inline-block";
    replaceBtn.style.display = "inline-block";
    if (detectPrettierParser(currentFilePath)) {
      fmtBtn.style.display = "inline-block";
    }
    ensureCodeMirror();
    if (cmEditor) {
      cmEditor.setOption("mode", detectCodeMirrorMode(currentFilePath));
    }
    if (!editor.dataset.loadedFor || editor.dataset.loadedFor !== currentFilePath) {
      setEditorValue(decoder.decode(currentFileBytes));
      editor.dataset.loadedFor = currentFilePath;
    }
    setTimeout(() => cmEditor?.refresh(), 10);
    updateEditorGutterAndCursor();
    return;
  }

  if (currentTab === "diff") {
    diffEl.style.display = "block";
    saveBtn.style.display = "inline-block";
    renderDiffView();
    return;
  }

  viewer.style.display = "block";
  if (currentTab === "text") {
    viewer.textContent = decoder.decode(currentFileBytes);
  } else {
    const t0 = performance.now();
    const hex = withWasmBytes(currentFileBytes, (ptr, len) => {
      wasm.generate_hex_dump(ptr, len, 16384);
      return readWasmOutput();
    });
    const elapsed = (performance.now() - t0).toFixed(2);
    document.getElementById("meta-time").textContent = `${elapsed} ms (Hex)`;
    viewer.textContent = hex;
  }
}

async function saveCurrentFile() {
  const wasm = getWasm();
  if (!currentFilePath || !wasm) return;
  const content = getEditorValue();
  const res = await fetch(apiUrl("/api/touch"), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ path: currentFilePath, content }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    showNotification(err.error || "Dosya kaydedilemedi (Yazma yetkisi yok).", "error");
    return;
  }
  currentFileBytes = encoder.encode(content);
  const t0 = performance.now();
  const analysisJson = withWasmBytes(currentFileBytes, (ptr, len) => {
    wasm.analyze_file(ptr, len);
    return readWasmOutput();
  });
  const elapsed = (performance.now() - t0).toFixed(2);
  const meta = JSON.parse(analysisJson);
  document.getElementById("meta-kind").textContent = meta.kind;
  document.getElementById("meta-stats").textContent = `${meta.size} B • ${meta.lines} L • ${meta.words} W`;
  document.getElementById("meta-time").textContent = `${elapsed} ms (${t("savedTag")})`;
  document.getElementById("meta-sha").textContent = meta.sha256;
  document.getElementById("editor-dirty-state").textContent = `✓ ${t("savedTag")}`;
  document.getElementById("editor-dirty-state").style.color = "#3fb950";
  runtime.fileManagers.forEach((fm) => fm.refresh());
}

function runWasmSearch(query) {
  const wasm = getWasm();
  const outEl = document.getElementById("wasm-search-result");
  if (!query || !currentFileBytes || !wasm) {
    outEl.textContent = "";
    return;
  }
  const needle = encoder.encode(query);
  const t0 = performance.now();

  const hayPtr = wasm.alloc(currentFileBytes.length || 1);
  const needlePtr = wasm.alloc(needle.length || 1);
  new Uint8Array(wasm.memory.buffer, hayPtr, currentFileBytes.length).set(currentFileBytes);
  new Uint8Array(wasm.memory.buffer, needlePtr, needle.length).set(needle);

  wasm.search_text(hayPtr, currentFileBytes.length, needlePtr, needle.length);
  const result = JSON.parse(readWasmOutput());

  wasm.dealloc(hayPtr, currentFileBytes.length || 1);
  wasm.dealloc(needlePtr, needle.length || 1);

  const elapsed = (performance.now() - t0).toFixed(2);
  outEl.textContent =
    result.count === 0
      ? `0 ${t("matches")} (${elapsed} ms)`
      : `${result.count} ${t("matches")} • ${t("linesWord")}: ${result.lines.join(", ")} (${elapsed} ms)`;
}
