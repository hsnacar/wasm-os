// ============================================================
// Module: System & Wasm Monitor + Diagnostics + Benchmark
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { runtime, escapeHtml, getActiveAccount, getIsSuperUser, maskIPsInText } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { getWasm, withWasmBytes, readWasmOutput, updateWasmStats } from "../../core/wasm.js";

export function initMonitorModule() {
  const toolbar = createToolbar({
    groups: [
      {
        id: "mon-tabs",
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: "Genel", i18n: "monTabOverview", dataset: { montab: "overview" } },
          { type: "button", className: "tab", text: "Süreçler", i18n: "monTabProcs", dataset: { montab: "procs" } },
          { type: "button", className: "tab", text: "Docker", dataset: { montab: "docker" } },
          { type: "button", className: "tab", text: "Ağ & Güvenlik", i18n: "monTabSecurity", dataset: { montab: "security" } },
        ],
      },
      {
        items: [
          { type: "button", id: "btn-mon-refresh", className: "btn btn-sm", text: "↻ Yenile", i18n: "refresh", onClick: () => { loadLiveMetrics(); loadDiagnostics(); } },
        ],
      },
    ],
  });

  const body = `
    <div class="monitor-body">
      <div id="mon-pane-overview" class="mon-pane">
        <div class="monitor-card">
          <h4>🐧 <span data-i18n="dockerContainer">Sistem Bilgisi</span></h4>
          <div id="mon-linux-details" class="mon-kv">-</div>
        </div>
        <div class="monitor-card">
          <h4>📈 <span data-i18n="liveResources">Anlık Kaynak Kullanımı</span></h4>
          <div class="mon-meters">
            <div class="hud-meter">
              <div class="hud-row"><span>CPU</span><strong id="mon-cpu">-</strong></div>
              <div class="meter-track"><div id="mon-cpu-bar" class="meter-fill fill-blue" style="width:0%"></div></div>
            </div>
            <div class="hud-meter">
              <div class="hud-row"><span>RAM</span><strong id="mon-ram">-</strong></div>
              <div class="meter-track"><div id="mon-ram-bar" class="meter-fill fill-purple" style="width:0%"></div></div>
            </div>
            <div class="hud-meter">
              <div class="hud-row"><span>HDD</span><strong id="mon-disk">-</strong></div>
              <div class="meter-track"><div id="mon-disk-bar" class="meter-fill fill-green" style="width:0%"></div></div>
            </div>
          </div>
        </div>
        <div class="monitor-card">
          <h4>⚡ <span data-i18n="wasmEngine">Rust WebAssembly Motoru</span></h4>
          <div id="mon-wasm-details" class="mon-kv">-</div>
        </div>
        <div class="monitor-card">
          <h4>🚀 <span data-i18n="benchTitle">Wasm Hız Testi (1 MB SHA-256)</span></h4>
          <p class="subtitle" data-i18n="benchDesc">Tarayıcıda 1 MB rastgele veriyi Wasm belleğine kopyalayıp SHA-256 hesaplar.</p>
          <div class="bench-row">
            <button id="btn-bench" class="btn btn-primary btn-sm" data-i18n="runBench">Benchmark Çalıştır</button>
            <span id="bench-result" class="bench-out">-</span>
          </div>
        </div>
      </div>

      <div id="mon-pane-procs" class="mon-pane" style="display:none;">
        <div class="monitor-card">
          <h4 data-i18n="topProcesses">En Çok Kaynak Kullanan Süreçler (ps)</h4>
          <pre id="diag-procs" class="diag-pre">-</pre>
        </div>
        <div class="monitor-card">
          <h4 data-i18n="systemdServices">Servisler (systemd)</h4>
          <pre id="diag-services" class="diag-pre">-</pre>
        </div>
      </div>

      <div id="mon-pane-docker" class="mon-pane" style="display:none;">
        <div class="monitor-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h4 style="margin:0;">🐳 Docker Container Yönetimi</h4>
            <button id="btn-docker-refresh" class="btn btn-sm" type="button">↻ Yenile</button>
          </div>
          <div id="diag-docker-wrap">
            <div id="diag-docker" class="empty">Yükleniyor...</div>
          </div>
        </div>
        <div id="docker-logs-wrap" class="monitor-card" style="display:none;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <strong id="docker-logs-title" style="font-size:12px;">Container Logları</strong>
            <button id="btn-docker-close-logs" class="btn btn-sm" type="button">×</button>
          </div>
          <pre id="docker-logs-pre" class="diag-pre" style="max-height:160px;margin:0;"></pre>
        </div>
      </div>

      <div id="mon-pane-security" class="mon-pane" style="display:none;">
        <div class="monitor-card">
          <h4 data-i18n="listeningPortsTitle">Dinlenen Portlar (Sarı: Dışa Açık • Yeşil: Yerel)</h4>
          <div id="diag-ports" class="diag-ports"></div>
        </div>
        <div class="monitor-card">
          <h4 data-i18n="sshAndSessions">SSH Ayarları &amp; Aktif Oturumlar</h4>
          <div id="diag-ssh" class="mon-kv">-</div>
        </div>
        <div class="monitor-card">
          <h4 data-i18n="diskInodesTitle">Disk &amp; Inode Durumu (df -h / df -i)</h4>
          <pre id="diag-disk" class="diag-pre">-</pre>
        </div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-monitor",
    title: "Sistem Monitörü",
    titleI18n: "monitorTitle",
    geometry: { top: 76, left: 210, width: 620, height: 470 },
    toolbar,
    body,
    onOpen: () => loadDiagnostics(),
  });

  document.querySelectorAll("[data-montab]").forEach((btn) => {
    btn.addEventListener("click", () => setMonTab(btn.dataset.montab));
  });
  document.getElementById("btn-bench").onclick = runWasmBenchmark;
  document.getElementById("btn-docker-refresh")?.addEventListener("click", loadDockerContainers);
  document.getElementById("btn-docker-close-logs")?.addEventListener("click", () => {
    const w = document.getElementById("docker-logs-wrap");
    if (w) w.style.display = "none";
  });
}

export function setMonTab(tab) {
  document.querySelectorAll("[data-montab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.montab === tab);
  });
  ["overview", "procs", "docker", "security"].forEach((name) => {
    document.getElementById(`mon-pane-${name}`).style.display = name === tab ? "flex" : "none";
  });
}

export async function loadSysInfo() {
  const pill = document.getElementById("sysinfo-pill");
  const mon = document.getElementById("mon-linux-details");
  const acc = getActiveAccount();
  const topUser = document.getElementById("topbar-user");
  const hudOs = document.getElementById("hud-os");
  const hudHost = document.getElementById("hud-host");
  try {
    const res = await fetch(apiUrl("/api/sysinfo"), { headers: apiHeaders() });
    if (!res.ok) throw new Error("offline");
    const info = await res.json();
    runtime.currentUser = info.user || "user";
    runtime.currentHostname = info.hostname || "linux";
    runtime.currentRootPath = info.root || "/";
    runtime.userGroups = info.groups || [];
    runtime.allowedDirs = info.allowedDirs || [];
    runtime.fileManagers.forEach((fm) => fm.renderSidebar?.());
    if (pill) pill.textContent = `${info.distro} (${info.arch}) • ${runtime.currentUser}@${runtime.currentHostname}`;
    if (topUser) topUser.textContent = `${acc.name} (${runtime.currentUser})`;
    if (hudOs) hudOs.textContent = `${info.distro} (${info.arch})`;
    if (hudHost) hudHost.textContent = `${runtime.currentUser}@${runtime.currentHostname}`;
    if (mon) {
      mon.innerHTML =
        `OS: <strong>${info.distro}</strong> (${info.os}/${info.arch})<br>` +
        `User/Host: <strong>${runtime.currentUser}@${runtime.currentHostname}</strong> • Root: <strong>${info.root}</strong>`;
    }
    const hudMcp = document.getElementById("hud-mcp");
    if (hudMcp) {
      fetch(apiUrl("/mcp"), {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((m) => {
          const n = m?.result?.tools?.length;
          if (typeof n === "number") hudMcp.textContent = `/mcp • ${n} tools`;
        })
        .catch(() => {});
    }
    return true;
  } catch {
    if (topUser) topUser.textContent = `${acc.name} (Offline)`;
    if (pill) pill.textContent = "Offline";
    if (mon) mon.textContent = "Offline";
    if (hudOs) hudOs.textContent = "Offline";
    if (hudHost) hudHost.textContent = acc.vpsHost || acc.endpoint || "Offline";
    return false;
  }
}

export async function loadLiveMetrics() {
  try {
    const res = await fetch(apiUrl("/api/metrics"));
    if (!res.ok) return;
    const m = await res.json();

    const cpuTxt = `${m.cpuPercent.toFixed(1)}% (${m.cpuCores}c)`;
    const ramTxt = `${Math.round(m.memUsedMB)} / ${Math.round(m.memTotalMB)} MB (${m.memPercent.toFixed(0)}%)`;
    const diskTxt = `${m.diskUsedGB.toFixed(1)} / ${m.diskTotalGB.toFixed(1)} GB (${m.diskPercent.toFixed(0)}%)`;

    const cpuW = `${Math.min(100, Math.max(2, m.cpuPercent)).toFixed(1)}%`;
    const ramW = `${Math.min(100, m.memPercent).toFixed(1)}%`;
    const diskW = `${Math.min(100, m.diskPercent).toFixed(1)}%`;

    document.getElementById("hud-cpu").textContent = cpuTxt;
    document.getElementById("hud-ram").textContent = ramTxt;
    document.getElementById("hud-disk").textContent = diskTxt;
    document.getElementById("hud-cpu-bar").style.width = cpuW;
    document.getElementById("hud-ram-bar").style.width = ramW;
    document.getElementById("hud-disk-bar").style.width = diskW;

    document.getElementById("mon-cpu").textContent = `${cpuTxt} • load ${m.loadAvg}`;
    document.getElementById("mon-ram").textContent = ramTxt;
    document.getElementById("mon-disk").textContent = diskTxt;
    document.getElementById("mon-cpu-bar").style.width = cpuW;
    document.getElementById("mon-ram-bar").style.width = ramW;
    document.getElementById("mon-disk-bar").style.width = diskW;
  } catch {}
}

export async function loadDiagnostics() {
  try {
    const res = await fetch(apiUrl("/api/diagnostics"), { headers: apiHeaders() });
    if (!res.ok) return;
    const d = await res.json();

    const procsEl = document.getElementById("diag-procs");
    const rawProcs = (d.processes || "").trim();
    if (procsEl) {
      if (!rawProcs) {
        procsEl.textContent = "-";
      } else {
        const lines = rawProcs.split("\n");
        let html = `<div style="font-size:11px;color:var(--muted);margin-bottom:6px;">${getIsSuperUser() ? "Tüm sistem süreçleri" : "Yalnızca kendi kullanıcı süreçleriniz"}</div>`;
        html += `<table class="file-table" style="font-size:11.5px;"><thead><tr><th>PID</th><th>USER</th><th>CPU%</th><th>MEM%</th><th>CMD</th><th></th></tr></thead><tbody>`;
        for (const ln of lines.slice(1)) {
          const cols = ln.trim().split(/\s+/);
          if (cols.length < 3) continue;
          const pid = cols[0];
          const usr = cols[1];
          const cpu = cols.length >= 5 ? cols[2] : "-";
          const mem = cols.length >= 5 ? cols[3] : "-";
          const cmd = cols.length >= 5 ? cols.slice(4).join(" ") : cols.slice(2).join(" ");
          html += `<tr><td><code>${escapeHtml(pid)}</code></td><td>${escapeHtml(usr)}</td><td>${escapeHtml(cpu)}</td><td>${escapeHtml(mem)}</td><td>${escapeHtml(cmd)}</td><td style="text-align:right;"><button class="btn btn-sm btn-danger mon-kill-btn" data-pid="${escapeHtml(pid)}" style="padding:1px 6px;font-size:10px;">Kill</button></td></tr>`;
        }
        html += `</tbody></table>`;
        procsEl.innerHTML = html;
        procsEl.querySelectorAll(".mon-kill-btn").forEach((btn) => {
          btn.onclick = async () => {
            const pid = Number(btn.dataset.pid);
            if (!confirm(`PID ${pid} sonlandırılsın mı?`)) return;
            const kres = await fetch(apiUrl("/api/proc/kill"), {
              method: "POST",
              headers: apiHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({ pid, signal: "TERM" }),
            });
            if (!kres.ok) {
              const err = await kres.json().catch(() => ({}));
              showNotification(err.error || "Kill başarısız", "error");
              return;
            }
            showNotification(`PID ${pid} sonlandırıldı.`, "success");
            loadDiagnostics();
          };
        });
      }
    }
    document.getElementById("diag-services").textContent = d.services || "systemd yok / erişilemedi";
    loadDockerContainers();
    document.getElementById("diag-disk").textContent = `${d.diskDF || ""}\n\n${d.inodeDF || ""}`.trim();

    const sshd = d.sshd || {};
    document.getElementById("diag-ssh").innerHTML =
      `SSH Port: <strong>${escapeHtml(sshd.port || "22")}</strong> • ` +
      `PermitRootLogin: <strong>${escapeHtml(sshd.permitRoot || "-")}</strong> • ` +
      `PasswordAuth: <strong>${escapeHtml(sshd.passwordAuth || "-")}</strong><br>` +
      `${t("monActiveSessions")} (<code>who</code>): <strong>${escapeHtml(maskIPsInText(d.who || "-"))}</strong>`;

    const portsEl = document.getElementById("diag-ports");
    portsEl.innerHTML = "";
    for (const p of d.ports || []) {
      const isPublic = p.addr === "0.0.0.0" || p.addr === "::";
      const badge = document.createElement("span");
      badge.className = `port-badge ${isPublic ? "pub" : "loc"}`;
      badge.textContent = `${p.addr}:${p.port} (${isPublic ? "PUBLIC" : "LOCAL"})`;
      portsEl.appendChild(badge);
    }
  } catch {}
}

export async function loadDockerContainers() {
  const wrap = document.getElementById("diag-docker-wrap");
  if (!wrap) return;
  try {
    const res = await fetch(apiUrl("/api/docker/list"), { headers: apiHeaders() });
    const data = await res.json();
    if (!data.installed) {
      wrap.innerHTML = `<div class="empty">Docker bu sunucuda kurulu değil.</div>`;
      return;
    }
    if (!data.canManage) {
      wrap.innerHTML = `<div class="empty">🔒 Docker yönetimi için <code>sudo</code> veya <code>docker</code> grubu yetkisi gereklidir.</div>`;
      return;
    }
    if (data.error) {
      wrap.innerHTML = `<div class="empty">${escapeHtml(data.error)}</div>`;
      return;
    }
    const list = data.containers || [];
    if (list.length === 0) {
      wrap.innerHTML = `<div class="empty">Container bulunamadı.</div>`;
      return;
    }
    let html = `<table class="file-table" style="font-size:11.5px;"><thead><tr><th>Ad</th><th>İmaj</th><th>Durum</th><th>Portlar</th><th style="text-align:right;">İşlemler</th></tr></thead><tbody>`;
    for (const c of list) {
      const running = String(c.state || "").toLowerCase() === "running";
      const badgeColor = running ? "#3fb950" : "var(--muted)";
      html += `<tr>
        <td><strong>${escapeHtml(c.names || c.id)}</strong></td>
        <td><code>${escapeHtml(c.image || "-")}</code></td>
        <td><span class="perm-badge" style="color:${badgeColor};">${escapeHtml(c.status || c.state || "-")}</span></td>
        <td><code>${escapeHtml(c.ports || "-")}</code></td>
        <td style="text-align:right;white-space:nowrap;">
          ${running
            ? `<button class="btn btn-sm dk-act-btn" data-id="${escapeHtml(c.names || c.id)}" data-act="stop" style="padding:1px 6px;">⏹</button>
               <button class="btn btn-sm dk-act-btn" data-id="${escapeHtml(c.names || c.id)}" data-act="restart" style="padding:1px 6px;">↻</button>`
            : `<button class="btn btn-sm dk-act-btn" data-id="${escapeHtml(c.names || c.id)}" data-act="start" style="padding:1px 6px;">▶</button>`}
          <button class="btn btn-sm dk-logs-btn" data-id="${escapeHtml(c.names || c.id)}" style="padding:1px 6px;">Log</button>
          <button class="btn btn-sm btn-danger dk-act-btn" data-id="${escapeHtml(c.names || c.id)}" data-act="rm" style="padding:1px 6px;">Sil</button>
        </td>
      </tr>`;
    }
    html += `</tbody></table>`;
    wrap.innerHTML = html;

    wrap.querySelectorAll(".dk-act-btn").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.id;
        const action = btn.dataset.act;
        if (action === "rm" && !confirm(`"${id}" container'ı silinsin mi?`)) return;
        const ares = await fetch(apiUrl("/api/docker/action"), {
          method: "POST",
          headers: apiHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ id, action, force: action === "rm" }),
        });
        const out = await ares.json().catch(() => ({}));
        if (!ares.ok) {
          showNotification(out.error || `Docker ${action} başarısız`, "error");
          return;
        }
        showNotification(`${id}: ${action} tamamlandı.`, "success");
        loadDockerContainers();
      };
    });

    wrap.querySelectorAll(".dk-logs-btn").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.id;
        const lres = await fetch(apiUrl(`/api/docker/logs?id=${encodeURIComponent(id)}`), { headers: apiHeaders() });
        const out = await lres.json().catch(() => ({}));
        if (!lres.ok) {
          showNotification(out.error || "Log okunamadı", "error");
          return;
        }
        const lw = document.getElementById("docker-logs-wrap");
        const lt = document.getElementById("docker-logs-title");
        const lp = document.getElementById("docker-logs-pre");
        if (lw && lt && lp) {
          lt.textContent = `Loglar: ${id}`;
          lp.textContent = out.logs || "(log boş)";
          lw.style.display = "block";
        }
      };
    });
  } catch {
    wrap.innerHTML = `<div class="empty">Docker bilgisi alınamadı.</div>`;
  }
}

export function runWasmBenchmark() {
  const wasm = getWasm();
  if (!wasm) return;
  const out = document.getElementById("bench-result");
  const data = new Uint8Array(1024 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i & 0xff;

  const t0 = performance.now();
  const sha = withWasmBytes(data, (ptr, len) => {
    wasm.compute_sha256(ptr, len);
    return readWasmOutput();
  });
  const elapsed = (performance.now() - t0).toFixed(2);
  updateWasmStats();
  out.textContent = `1 MB SHA-256: ${elapsed} ms (${sha.slice(0, 12)}...)`;
}
