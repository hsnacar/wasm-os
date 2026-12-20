// ============================================================
// Module: Scheduled Tasks (Linux Crontab Manager)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { openWindow } from "../../core/windowManager.js";
import { openLogSourceInViewer } from "../logs/logs.js";

const CRON_MACRO_RE = /^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)$/i;
const CRON_FIELD_RE = /^[0-9*,/\-a-zA-Z]+$/;

function validateCronScheduleStr(raw) {
  const s = String(raw || "").trim();
  if (!s) return false;
  if (CRON_MACRO_RE.test(s)) return true;
  const parts = s.split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((p) => CRON_FIELD_RE.test(p));
}

function describeCronSchedule(s) {
  const v = String(s || "").trim().toLowerCase();
  if (v === "* * * * *") return "Her dakika";
  if (v === "0 * * * *" || v === "@hourly") return "Her saat başı";
  if (v === "0 0 * * *" || v === "@daily" || v === "@midnight") return "Her gün 00:00";
  if (v === "0 3 * * *") return "Her gece 03:00";
  if (v === "0 0 * * 0" || v === "@weekly") return "Her Pazar 00:00";
  if (v === "0 0 1 * *" || v === "@monthly") return "Her ayın 1'i 00:00";
  if (v === "@reboot") return "Sistem başlangıcında";
  return s;
}

export function initCronModule() {
  const toolbar = createToolbar({
    groups: [
      {
        items: [
          {
            type: "button",
            id: "btn-cron-toggle-form",
            className: "btn btn-primary btn-sm",
            text: "+ Yeni Görev",
            onClick: () => {
              const f = document.getElementById("cron-form-card");
              if (f) f.style.display = f.style.display === "none" ? "block" : "none";
            },
          },
          {
            type: "button",
            id: "btn-cron-refresh",
            className: "btn btn-sm",
            text: "↻ Yenile",
            onClick: loadCronJobs,
          },
          {
            type: "button",
            id: "btn-cron-logs",
            className: "btn btn-sm",
            text: "📜 Cron Logları",
            onClick: () => openLogSourceInViewer("__sysauth__"),
          },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;gap:10px;padding:12px;height:100%;overflow:auto;">
      <div id="cron-form-card" class="monitor-card" style="display:none;">
        <h4 style="margin-top:0;">+ Yeni Zamanlanmış Görev</h4>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
          <button type="button" class="btn btn-sm cron-preset" data-sched="* * * * *">Her Dakika</button>
          <button type="button" class="btn btn-sm cron-preset" data-sched="0 * * * *">Saatlik</button>
          <button type="button" class="btn btn-sm cron-preset" data-sched="0 3 * * *">Her Gece 03:00</button>
          <button type="button" class="btn btn-sm cron-preset" data-sched="0 0 * * 0">Haftalık</button>
          <button type="button" class="btn btn-sm cron-preset" data-sched="@reboot">@reboot</button>
        </div>
        <div class="acc-form-grid">
          <div>
            <label class="field-label" for="cron-schedule-input">Zamanlama (5 alan veya @makro)</label>
            <input id="cron-schedule-input" class="modal-input" type="text" placeholder="0 3 * * *" value="0 3 * * *" />
            <div id="cron-sched-hint" class="subtitle-inline" style="margin-top:2px;">Her gece 03:00</div>
          </div>
          <div>
            <label class="field-label" for="cron-comment-input">Açıklama (opsiyonel)</label>
            <input id="cron-comment-input" class="modal-input" type="text" placeholder="Gece yedekleme" />
          </div>
          <div style="grid-column:span 2;">
            <label class="field-label" for="cron-command-input">Komut</label>
            <input id="cron-command-input" class="modal-input" type="text" placeholder="/usr/local/bin/backup.sh >> /var/log/backup.log 2>&1" />
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-top:8px;">
          <button id="btn-cron-save" class="btn btn-primary btn-sm" type="button">Kaydet</button>
          <button id="btn-cron-cancel" class="btn btn-sm" type="button">İptal</button>
        </div>
      </div>

      <div class="monitor-card" style="padding:0;overflow:hidden;">
        <div style="padding:10px 12px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:12.5px;">Kullanıcı Crontab Görevleri</strong>
          <span id="cron-user-badge" class="perm-badge">-</span>
        </div>
        <div class="table-wrap" style="max-height:240px;overflow:auto;">
          <table class="file-table" style="font-size:12px;">
            <thead>
              <tr>
                <th>Zamanlama</th>
                <th>Komut</th>
                <th>Durum</th>
                <th style="text-align:right;">İşlemler</th>
              </tr>
            </thead>
            <tbody id="cron-jobs-body">
              <tr><td colspan="4" class="empty">Yükleniyor...</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div id="cron-run-wrap" class="monitor-card" style="display:none;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <strong style="font-size:12px;">Son Test Çıktısı</strong>
          <button id="btn-cron-close-out" class="btn btn-sm" type="button">×</button>
        </div>
        <pre id="cron-run-output" class="diag-pre" style="max-height:110px;margin:0;"></pre>
      </div>

      <div id="cron-sys-wrap" class="monitor-card" style="display:none;">
        <h4 style="margin-top:0;">Sistem Görevleri (<code>/etc/cron.d</code>)</h4>
        <div id="cron-sys-list" style="font-size:11.5px;"></div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-cron",
    title: "Zamanlanmış Görevler (Cron)",
    titleI18n: "cronTitle",
    geometry: { top: 82, left: 230, width: 700, height: 470 },
    toolbar,
    body,
    onOpen: () => loadCronJobs(),
  });

  document.querySelectorAll(".cron-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = document.getElementById("cron-schedule-input");
      if (inp) {
        inp.value = btn.dataset.sched;
        inp.dispatchEvent(new Event("input"));
      }
    });
  });

  const schedInput = document.getElementById("cron-schedule-input");
  schedInput?.addEventListener("input", () => {
    const ok = validateCronScheduleStr(schedInput.value);
    schedInput.classList.toggle("input-invalid", !ok);
    const hint = document.getElementById("cron-sched-hint");
    if (hint) {
      hint.textContent = ok ? describeCronSchedule(schedInput.value) : "Geçersiz cron formatı (ör: 0 3 * * *)";
      hint.style.color = ok ? "var(--muted)" : "#f0b429";
    }
  });

  document.getElementById("btn-cron-cancel")?.addEventListener("click", () => {
    const f = document.getElementById("cron-form-card");
    if (f) f.style.display = "none";
  });

  document.getElementById("btn-cron-close-out")?.addEventListener("click", () => {
    const w = document.getElementById("cron-run-wrap");
    if (w) w.style.display = "none";
  });

  document.getElementById("btn-cron-save")?.addEventListener("click", async () => {
    const schedule = document.getElementById("cron-schedule-input").value.trim();
    const command = document.getElementById("cron-command-input").value.trim();
    const comment = document.getElementById("cron-comment-input").value.trim();
    if (!validateCronScheduleStr(schedule)) {
      showNotification("Geçersiz cron zamanlama formatı.", "warn");
      return;
    }
    if (!command) {
      showNotification("Komut boş bırakılamaz.", "warn");
      return;
    }
    const res = await fetch(apiUrl("/api/cron/save"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ schedule, command, comment }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showNotification(data.error || "Cron görevi kaydedilemedi", "error");
      return;
    }
    document.getElementById("cron-command-input").value = "";
    document.getElementById("cron-comment-input").value = "";
    document.getElementById("cron-form-card").style.display = "none";
    showNotification("Zamanlanmış görev kaydedildi.", "success");
    loadCronJobs();
  });
}

export async function loadCronJobs() {
  const tbody = document.getElementById("cron-jobs-body");
  const badge = document.getElementById("cron-user-badge");
  const sysWrap = document.getElementById("cron-sys-wrap");
  const sysList = document.getElementById("cron-sys-list");
  if (!tbody) return;

  try {
    const res = await fetch(apiUrl("/api/cron/list"), { headers: apiHeaders() });
    const data = await res.json();
    if (badge) badge.textContent = data.user || "-";
    const jobs = data.jobs || [];

    if (jobs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty">${data.warning ? escapeHtml(data.warning) : "Tanımlı cron görevi yok."}</td></tr>`;
    } else {
      tbody.innerHTML = "";
      for (const j of jobs) {
        const tr = document.createElement("tr");
        const statusBadge = j.enabled
          ? `<span class="perm-badge" style="color:#3fb950;">Aktif</span>`
          : `<span class="perm-badge" style="color:var(--muted);">Pasif</span>`;
        const commentHtml = j.comment ? `<div style="font-size:10.5px;color:var(--muted);"># ${escapeHtml(j.comment)}</div>` : "";
        tr.innerHTML = `
          <td>
            <code>${escapeHtml(j.schedule)}</code>
            <div style="font-size:10.5px;color:var(--muted);">${escapeHtml(describeCronSchedule(j.schedule))}</div>
          </td>
          <td><code>${escapeHtml(j.command)}</code>${commentHtml}</td>
          <td>${statusBadge}</td>
          <td style="text-align:right;white-space:nowrap;">
            <button class="btn btn-sm cron-run-btn" title="Şimdi Test Et" style="padding:2px 6px;">Test</button>
            <button class="btn btn-sm cron-tog-btn" title="${j.enabled ? "Durdur" : "Aktif Et"}" style="padding:2px 6px;">${j.enabled ? "⏸" : "▶"}</button>
            <button class="btn btn-sm btn-danger cron-del-btn" style="padding:2px 6px;">Sil</button>
          </td>
        `;
        tr.querySelector(".cron-run-btn")?.addEventListener("click", async () => {
          const r = await fetch(apiUrl("/api/cron/run"), {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ command: j.command }),
          });
          const out = await r.json().catch(() => ({}));
          if (!r.ok) {
            showNotification(out.error || "Çalıştırılamadı", "error");
            return;
          }
          const wrap = document.getElementById("cron-run-wrap");
          const pre = document.getElementById("cron-run-output");
          if (wrap && pre) {
            wrap.style.display = "block";
            pre.textContent = `exitCode: ${out.exitCode}\n${out.stdout || ""}${out.stderr ? "\nstderr:\n" + out.stderr : ""}`.trim();
          }
        });
        tr.querySelector(".cron-tog-btn")?.addEventListener("click", async () => {
          const r = await fetch(apiUrl("/api/cron/toggle"), {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ lineIndex: j.lineIndex, enabled: !j.enabled }),
          });
          if (!r.ok) {
            const err = await r.json().catch(() => ({}));
            showNotification(err.error || "Durum değiştirilemedi", "error");
            return;
          }
          loadCronJobs();
        });
        tr.querySelector(".cron-del-btn")?.addEventListener("click", async () => {
          if (!confirm(`"${j.schedule} ${j.command}" görevi silinsin mi?`)) return;
          const r = await fetch(apiUrl("/api/cron/delete"), {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ lineIndex: j.lineIndex }),
          });
          if (!r.ok) {
            const err = await r.json().catch(() => ({}));
            showNotification(err.error || "Silinemedi", "error");
            return;
          }
          showNotification("Cron görevi silindi.", "info");
          loadCronJobs();
        });
        tbody.appendChild(tr);
      }
    }

    const sysJobs = data.systemJobs || [];
    if (sysWrap && sysList) {
      if (sysJobs.length > 0) {
        sysWrap.style.display = "block";
        sysList.innerHTML = sysJobs.map((s) => `<div><strong>${escapeHtml(s.file)}:</strong> <code>${escapeHtml(s.line)}</code></div>`).join("");
      } else {
        sysWrap.style.display = "none";
      }
    }
  } catch {
    tbody.innerHTML = `<tr><td colspan="4" class="empty">Crontab yüklenemedi.</td></tr>`;
  }
}
