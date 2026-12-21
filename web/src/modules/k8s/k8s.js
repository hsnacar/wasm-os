// ============================================================
// Module: Kubernetes Manager (kubectl)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { closeWindow } from "../../core/windowManager.js";
import { t } from "../../core/i18n.js";

let k8sTab = "pods";

export function initK8sModule() {
  const toolbar = createToolbar({
    groups: [
      {
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: t("k8sTabPods"), dataset: { k8stab: "pods" } },
          { type: "button", className: "tab", text: t("k8sTabDeployments"), dataset: { k8stab: "deps" } },
        ],
      },
      {
        items: [
          { type: "input", id: "k8s-ns-filter", className: "fm-filter", placeholder: t("k8sNsPlaceholder") },
          { type: "button", id: "btn-k8s-refresh", className: "btn btn-sm", text: t("refresh"), onClick: loadK8sStatus },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;gap:10px;padding:12px;height:100%;overflow:auto;">
      <div id="k8s-nodes-bar" class="diag-ports"></div>
      <div id="k8s-pane-pods" class="monitor-card" style="padding:0;overflow:hidden;">
        <div class="table-wrap" style="max-height:260px;overflow:auto;">
          <table class="file-table" style="font-size:12px;">
            <thead><tr><th>Namespace</th><th>Pod</th><th>${t("k8sColStatus")}</th><th>${t("k8sColReady")}</th><th>${t("k8sColRestart")}</th><th style="text-align:right;">${t("colAction")}</th></tr></thead>
            <tbody id="k8s-pods-body"><tr><td colspan="6" class="empty">${t("loading")}</td></tr></tbody>
          </table>
        </div>
      </div>

      <div id="k8s-pane-deps" class="monitor-card" style="display:none;padding:0;overflow:hidden;">
        <div class="table-wrap" style="max-height:260px;overflow:auto;">
          <table class="file-table" style="font-size:12px;">
            <thead><tr><th>Namespace</th><th>Deployment</th><th>Replicas</th><th style="text-align:right;">${t("colAction")}</th></tr></thead>
            <tbody id="k8s-deps-body"><tr><td colspan="4" class="empty">${t("loading")}</td></tr></tbody>
          </table>
        </div>
      </div>

      <div id="k8s-logs-wrap" class="monitor-card" style="display:none;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <strong id="k8s-logs-title" style="font-size:12px;">Pod Logları</strong>
          <button id="btn-k8s-close-logs" class="btn btn-sm" type="button">×</button>
        </div>
        <pre id="k8s-logs-pre" class="diag-pre" style="max-height:140px;margin:0;"></pre>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-k8s",
    title: "Kubernetes (kubectl)",
    titleI18n: "k8sTitle",
    geometry: { top: 96, left: 270, width: 700, height: 470 },
    toolbar,
    body,
    onOpen: () => loadK8sStatus(),
  });

  document.querySelectorAll("[data-k8stab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      k8sTab = btn.dataset.k8stab;
      document.querySelectorAll("[data-k8stab]").forEach((b) => b.classList.toggle("active", b === btn));
      const pp = document.getElementById("k8s-pane-pods");
      const pd = document.getElementById("k8s-pane-deps");
      if (pp) pp.style.display = k8sTab === "pods" ? "block" : "none";
      if (pd) pd.style.display = k8sTab === "deps" ? "block" : "none";
    });
  });

  document.getElementById("btn-k8s-close-logs")?.addEventListener("click", () => {
    const w = document.getElementById("k8s-logs-wrap");
    if (w) w.style.display = "none";
  });

  checkK8sAvailability();
}

export async function checkK8sAvailability() {
  try {
    const res = await fetch(apiUrl("/api/k8s/status"), { headers: apiHeaders() });
    const data = res.ok ? await res.json() : { installed: false };
    const show = Boolean(data.installed && data.connected !== false);
    document
      .querySelectorAll('[data-open="win-k8s"], [data-dock="win-k8s"], .cp-open-win[data-win="win-k8s"]')
      .forEach((el) => {
        el.style.display = show ? "" : "none";
      });
    if (!show && document.getElementById("win-k8s")?.style.display !== "none") {
      closeWindow("win-k8s");
    }
    return data;
  } catch {
    document
      .querySelectorAll('[data-open="win-k8s"], [data-dock="win-k8s"], .cp-open-win[data-win="win-k8s"]')
      .forEach((el) => {
        el.style.display = "none";
      });
    if (document.getElementById("win-k8s")?.style.display !== "none") {
      closeWindow("win-k8s");
    }
    return { installed: false };
  }
}

export async function loadK8sStatus() {
  const podsBody = document.getElementById("k8s-pods-body");
  const depsBody = document.getElementById("k8s-deps-body");
  const nodesBar = document.getElementById("k8s-nodes-bar");
  const ns = document.getElementById("k8s-ns-filter")?.value.trim() || "";
  if (!podsBody) return;

  const res = await fetch(apiUrl(`/api/k8s/status${ns ? `?namespace=${encodeURIComponent(ns)}` : ""}`), { headers: apiHeaders() });
  const data = res.ok ? await res.json() : { installed: false };
  if (!data.installed) {
    podsBody.innerHTML = `<tr><td colspan="6" class="empty">${t("k8sNotInstalled")}</td></tr>`;
    return;
  }
  if (data.error) {
    podsBody.innerHTML = `<tr><td colspan="6" class="empty">${escapeHtml(data.error)}</td></tr>`;
    return;
  }

  if (nodesBar) {
    nodesBar.innerHTML = (data.nodes || [])
      .map((n) => `<span class="port-badge ${n.status === "Ready" ? "loc" : "pub"}">☸ ${escapeHtml(n.name)} (${escapeHtml(n.status)})</span>`)
      .join("");
  }

  const pods = data.pods || [];
  if (pods.length === 0) {
    podsBody.innerHTML = `<tr><td colspan="6" class="empty">${t("k8sNoPods")}</td></tr>`;
  } else {
    podsBody.innerHTML = "";
    for (const p of pods) {
      const tr = document.createElement("tr");
      const ok = p.phase === "Running" || p.phase === "Succeeded";
      tr.innerHTML = `
        <td><code>${escapeHtml(p.namespace)}</code></td>
        <td><strong>${escapeHtml(p.name)}</strong></td>
        <td><span class="perm-badge" style="color:${ok ? "#3fb950" : "#f0b429"};">${escapeHtml(p.phase)}</span></td>
        <td>${escapeHtml(p.ready)}</td>
        <td>${p.restarts}</td>
        <td style="text-align:right;white-space:nowrap;">
          <button class="btn btn-sm k8s-log-btn" style="padding:1px 6px;">Log</button>
          <button class="btn btn-sm btn-danger k8s-del-pod-btn" style="padding:1px 6px;">${t("deleteBtn")}</button>
        </td>
      `;
      tr.querySelector(".k8s-log-btn")?.addEventListener("click", async () => {
        const lr = await fetch(apiUrl(`/api/k8s/logs?namespace=${encodeURIComponent(p.namespace)}&pod=${encodeURIComponent(p.name)}`), { headers: apiHeaders() });
        const out = await lr.json().catch(() => ({}));
        if (!lr.ok) showNotification(out.error || t("k8sLogErr"), "error");
        else {
          document.getElementById("k8s-logs-title").textContent = `${t("k8sPodLogsTitle")}: ${p.namespace}/${p.name}`;
          document.getElementById("k8s-logs-pre").textContent = out.logs || "-";
          document.getElementById("k8s-logs-wrap").style.display = "block";
        }
      });
      tr.querySelector(".k8s-del-pod-btn")?.addEventListener("click", async () => {
        if (!confirm(`${p.namespace}/${p.name}?`)) return;
        const ar = await fetch(apiUrl("/api/k8s/action"), {
          method: "POST",
          headers: apiHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ action: "delete_pod", namespace: p.namespace, name: p.name }),
        });
        if (!ar.ok) showNotification(t("k8sScaleErr"), "error");
        else {
          showNotification(`${p.name} ${t("k8sDeletedMsg")}`, "info");
          loadK8sStatus();
        }
      });
      podsBody.appendChild(tr);
    }
  }

  const deps = data.deployments || [];
  if (depsBody) {
    if (deps.length === 0) {
      depsBody.innerHTML = `<tr><td colspan="4" class="empty">${t("k8sNoDeps")}</td></tr>`;
    } else {
      depsBody.innerHTML = "";
      for (const d of deps) {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td><code>${escapeHtml(d.namespace)}</code></td>
          <td><strong>${escapeHtml(d.name)}</strong></td>
          <td>${d.ready}/${d.replicas}</td>
          <td style="text-align:right;white-space:nowrap;">
            <button class="btn btn-sm k8s-scale-btn" style="padding:1px 6px;">Scale</button>
            <button class="btn btn-sm k8s-restart-btn" style="padding:1px 6px;">${t("k8sRestartBtn")}</button>
          </td>
        `;
        tr.querySelector(".k8s-scale-btn")?.addEventListener("click", async () => {
          const val = prompt(`${d.namespace}/${d.name} replicas (0-50):`, String(d.replicas));
          if (val === null) return;
          const ar = await fetch(apiUrl("/api/k8s/action"), {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ action: "scale", namespace: d.namespace, name: d.name, replicas: Number(val) }),
          });
          if (!ar.ok) showNotification(t("k8sScaleErr"), "error");
          else {
            showNotification(`${d.name} → ${val} replica`, "success");
            loadK8sStatus();
          }
        });
        tr.querySelector(".k8s-restart-btn")?.addEventListener("click", async () => {
          const ar = await fetch(apiUrl("/api/k8s/action"), {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ action: "rollout_restart", namespace: d.namespace, name: d.name }),
          });
          if (!ar.ok) showNotification(t("k8sRestartErr"), "error");
          else {
            showNotification(`${d.name} ${t("k8sRestartedMsg")}`, "success");
            loadK8sStatus();
          }
        });
        depsBody.appendChild(tr);
      }
    }
  }
}
