// ============================================================
// Reusable UI Component: Unified Toolbar & Controls
// ============================================================

/**
 * Creates a standardized .win-toolbar element shared by all WasmOS windows.
 * Any change here applies uniformly across every module's toolbar.
 */
export function createToolbar({ id = "", hidden = false, extraClass = "", groups = [] } = {}) {
  const bar = document.createElement("div");
  bar.className = `win-toolbar${extraClass ? ` ${extraClass}` : ""}`;
  if (id) bar.id = id;
  if (hidden) bar.style.display = "none";

  for (const grp of groups) {
    if (grp instanceof HTMLElement) {
      bar.appendChild(grp);
      continue;
    }
    const groupEl = document.createElement("div");
    groupEl.className = `toolbar-group${grp.className ? ` ${grp.className}` : ""}`;
    if (grp.id) groupEl.id = grp.id;
    if (grp.flex) groupEl.style.flex = String(grp.flex);
    if (grp.html) {
      groupEl.innerHTML = grp.html;
    } else if (Array.isArray(grp.items)) {
      for (const item of grp.items) {
        if (item instanceof HTMLElement) {
          groupEl.appendChild(item);
        } else if (item?.type === "button") {
          groupEl.appendChild(createToolbarButton(item));
        } else if (item?.type === "input") {
          groupEl.appendChild(createToolbarInput(item));
        } else if (item?.type === "select") {
          groupEl.appendChild(createToolbarSelect(item));
        } else if (item?.type === "span") {
          const sp = document.createElement("span");
          if (item.id) sp.id = item.id;
          if (item.className) sp.className = item.className;
          if (item.i18n) sp.dataset.i18n = item.i18n;
          sp.textContent = item.text || "";
          groupEl.appendChild(sp);
        }
      }
    }
    bar.appendChild(groupEl);
  }
  return bar;
}

export function createToolbarButton({
  id = "",
  className = "btn btn-sm",
  text = "",
  title = "",
  i18n = "",
  i18nTitle = "",
  hidden = false,
  dataset = {},
  onClick = null,
} = {}) {
  const btn = document.createElement("button");
  if (id) btn.id = id;
  btn.className = className;
  btn.textContent = text;
  if (title) btn.title = title;
  if (i18n) btn.dataset.i18n = i18n;
  if (i18nTitle) btn.dataset.i18nTitle = i18nTitle;
  if (hidden) btn.style.display = "none";
  for (const [k, v] of Object.entries(dataset)) btn.dataset[k] = v;
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

export function createToolbarInput({
  id = "",
  className = "tb-input",
  type = "text",
  value = "",
  placeholder = "",
  i18nPlaceholder = "",
  flex = "",
} = {}) {
  const input = document.createElement("input");
  if (id) input.id = id;
  input.className = className;
  input.type = type;
  if (value) input.value = value;
  if (placeholder) input.placeholder = placeholder;
  if (i18nPlaceholder) input.dataset.i18nPlaceholder = i18nPlaceholder;
  if (flex) input.style.flex = flex;
  return input;
}

export function createToolbarSelect({ id = "", className = "tb-input", options = [], flex = "" } = {}) {
  const sel = document.createElement("select");
  if (id) sel.id = id;
  sel.className = className;
  if (flex) sel.style.flex = flex;
  for (const opt of options) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    sel.appendChild(o);
  }
  return sel;
}
