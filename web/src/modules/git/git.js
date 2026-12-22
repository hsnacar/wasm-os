// ============================================================
// Module: Git & GitHub Manager
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl, apiHeaders } from "../../core/api.js";
import { escapeHtml, runtime } from "../../core/state.js";
import { showNotification } from "../../core/notify.js";
import { openWindow } from "../../core/windowManager.js";
import { t } from "../../core/i18n.js";

let gitTab = "changes";
let currentRepoRoot = "";

function formatDiffHtml(diffText) {
  if (!diffText || !diffText.trim()) return `<div class="empty">${t("gitNoDiff")}</div>`;
  return diffText
    .split("\n")
    .map((ln) => {
      const esc = escapeHtml(ln);
      if (ln.startsWith("+") && !ln.startsWith("+++")) {
        return `<div style="color:#3fb950;background:rgba(63,185,80,0.08);">${esc}</div>`;
      }
      if (ln.startsWith("-") && !ln.startsWith("---")) {
        return `<div style="color:#f85149;background:rgba(248,81,73,0.08);">${esc}</div>`;
      }
      if (ln.startsWith("@@")) {
        return `<div style="color:#58a6ff;">${esc}</div>`;
      }
      return `<div>${esc}</div>`;
    })
    .join("");
}

function switchGitTab(tab) {
  gitTab = tab;
  document.querySelectorAll("[data-gittab]").forEach((b) => b.classList.toggle("active", b.dataset.gittab === tab));
  ["changes", "commits", "github"].forEach((k) => {
    const el = document.getElementById(`git-pane-${k}`);
    if (el) el.style.display = k === tab ? "flex" : "none";
  });
}

export function initGitModule() {
  const toolbar = createToolbar({
    groups: [
      {
        className: "view-tabs",
        items: [
          { type: "button", className: "tab active", text: t("gitTabChanges"), dataset: { gittab: "changes", i18n: "gitTabChanges" } },
          { type: "button", className: "tab", text: t("gitTabCommits"), dataset: { gittab: "commits", i18n: "gitTabCommits" } },
          { type: "button", className: "tab", text: "GitHub", dataset: { gittab: "github" } },
        ],
      },
      {
        items: [
          { type: "button", id: "btn-git-fetch", className: "btn btn-sm", text: "Fetch", onClick: () => runGitAction("fetch") },
          { type: "button", id: "btn-git-pull", className: "btn btn-sm", text: "⬇ Pull", onClick: () => runGitAction("pull") },
          { type: "button", id: "btn-git-push", className: "btn btn-primary btn-sm", text: "⬆ Push", onClick: () => runGitAction("push") },
          { type: "button", id: "btn-git-refresh", className: "btn btn-sm", text: t("refresh"), dataset: { i18n: "refresh" }, onClick: () => loadGitStatus() },
        ],
      },
    ],
  });

  const body = `
    <div style="display:flex;flex-direction:column;gap:10px;padding:12px;height:100%;overflow:auto;">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <select id="git-repo-select" class="modal-input" style="flex:1;min-width:180px;"></select>
        <input id="git-path-input" class="modal-input" type="text" placeholder="/path/to/repo" style="flex:1;min-width:160px;" />
        <button id="btn-git-load-path" class="btn btn-sm" type="button" data-i18n="loadBtn">${t("loadBtn")}</button>
        <select id="git-branch-select" class="modal-input" style="width:140px;"></select>
      </div>

      <div id="git-pane-changes" style="display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;">
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="git-commit-msg" class="modal-input" type="text" data-i18n-placeholder="gitCommitPlaceholder" placeholder="${t("gitCommitPlaceholder")}" style="flex:1;" />
          <button id="btn-git-commit" class="btn btn-primary btn-sm" type="button" data-i18n="gitCommitBtn">${t("gitCommitBtn")}</button>
        </div>
        <div style="display:grid;grid-template-columns:250px 1fr;gap:10px;flex:1;min-height:220px;">
          <div class="monitor-card" style="padding:8px;overflow:auto;">
            <div style="font-size:11.5px;font-weight:600;margin-bottom:6px;color:var(--muted);" data-i18n="gitChangedFiles">${t("gitChangedFiles")}</div>
            <div id="git-changes-list" style="display:flex;flex-direction:column;gap:4px;"></div>
          </div>
          <div class="monitor-card" style="padding:8px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.45;">
            <div id="git-diff-view"><div class="empty" data-i18n="gitSelectFileDiff">${t("gitSelectFileDiff")}</div></div>
          </div>
        </div>
      </div>

      <div id="git-pane-commits" class="monitor-card" style="display:none;flex-direction:column;padding:0;overflow:hidden;">
        <div class="table-wrap" style="max-height:330px;overflow:auto;">
          <table class="file-table" style="font-size:12px;">
            <thead><tr><th>Hash</th><th data-i18n="gitColMsg">${t("gitColMsg")}</th><th data-i18n="gitColAuthor">${t("gitColAuthor")}</th><th data-i18n="gitColDate">${t("gitColDate")}</th></tr></thead>
            <tbody id="git-commits-body"></tbody>
          </table>
        </div>
      </div>

      <div id="git-pane-github" style="display:none;flex-direction:column;gap:10px;">
        <div id="git-gh-info" class="monitor-card">
          <div class="empty" data-i18n="gitNoRemote">${t("gitNoRemote")}</div>
        </div>
        <div class="monitor-card">
          <h4 style="margin-top:0;" data-i18n="gitCloneTitle">${t("gitCloneTitle")}</h4>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <input id="git-clone-url" class="modal-input" type="text" placeholder="https://github.com/owner/repo.git" style="flex:2;min-width:190px;" />
            <input id="git-clone-dir" class="modal-input" type="text" placeholder="repo" style="flex:1;min-width:120px;" />
            <button id="btn-git-clone" class="btn btn-primary btn-sm" type="button">Clone</button>
          </div>
        </div>
      </div>
    </div>
  `;

  createOsWindow({
    id: "win-git",
    title: "Git / GitHub",
    titleI18n: "gitTitle",
    geometry: { top: 64, left: 195, width: 780, height: 520 },
    toolbar,
    body,
    onOpen: () => loadGitStatus(),
  });

  document.querySelectorAll("[data-gittab]").forEach((btn) => {
    btn.addEventListener("click", () => switchGitTab(btn.dataset.gittab));
  });

  document.getElementById("git-repo-select")?.addEventListener("change", (e) => {
    if (e.target.value) loadGitStatus(e.target.value);
  });

  document.getElementById("btn-git-load-path")?.addEventListener("click", () => {
    const p = document.getElementById("git-path-input")?.value.trim();
    if (p) loadGitStatus(p);
  });

  document.getElementById("git-branch-select")?.addEventListener("change", async (e) => {
    const br = e.target.value;
    if (br && currentRepoRoot) {
      await runGitAction("checkout", { branch: br });
    }
  });

  document.getElementById("btn-git-commit")?.addEventListener("click", async () => {
    const msg = document.getElementById("git-commit-msg")?.value.trim();
    if (!msg) {
      showNotification(t("gitNeedCommitMsg"), "warn");
      return;
    }
    const ok = await runGitAction("commit", { message: msg });
    if (ok) document.getElementById("git-commit-msg").value = "";
  });

  document.getElementById("btn-git-clone")?.addEventListener("click", async () => {
    const url = document.getElementById("git-clone-url")?.value.trim();
    const dir = document.getElementById("git-clone-dir")?.value.trim();
    if (!url || !dir) return;
    const res = await fetch(apiUrl("/api/git/action"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ action: "clone", url, path: dir }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) showNotification(out.error || t("gitActionErr"), "error");
    else {
      showNotification(`Cloned → ${dir}`, "success");
      loadGitStatus(dir);
    }
  });

  runtime.onLanguageChange.push(() => {
    if (document.getElementById("win-git")?.style.display !== "none") {
      loadGitStatus(currentRepoRoot);
    }
  });
}

async function runGitAction(action, extra = {}) {
  const path = currentRepoRoot || document.getElementById("git-path-input")?.value.trim() || "";
  if (!path) return false;
  const res = await fetch(apiUrl("/api/git/action"), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ action, path, ...extra }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    showNotification(out.error || t("gitActionErr"), "error");
    return false;
  }
  showNotification(`git ${action}: OK`, "success");
  await loadGitStatus(path);
  return true;
}

export async function openGitRepo(path) {
  openWindow("win-git");
  await loadGitStatus(path);
}

export async function loadGitStatus(targetPath) {
  const pathArg = targetPath !== undefined ? targetPath : currentRepoRoot;
  const q = pathArg ? `?path=${encodeURIComponent(pathArg)}` : "";
  const res = await fetch(apiUrl(`/api/git/status${q}`), { headers: apiHeaders() });
  const data = await res.json().catch(() => ({}));

  const repoSel = document.getElementById("git-repo-select");
  const pathInp = document.getElementById("git-path-input");
  const brSel = document.getElementById("git-branch-select");
  const changesList = document.getElementById("git-changes-list");
  const commitsBody = document.getElementById("git-commits-body");

  if (!data.gitInstalled) {
    if (changesList) changesList.innerHTML = `<div class="empty">${t("gitNotInstalled")}</div>`;
    return;
  }

  const repos = data.repos || [];
  if (repoSel) {
    repoSel.innerHTML = repos.length
      ? repos.map((rp) => `<option value="${escapeHtml(rp)}" ${rp === data.repoRoot ? "selected" : ""}>${escapeHtml(rp)}</option>`).join("")
      : `<option value="">${escapeHtml(t("gitNoReposFound"))}</option>`;
  }

  if (!data.isRepo) {
    currentRepoRoot = "";
    if (changesList) changesList.innerHTML = `<div class="empty">${t("gitNotARepo")}</div>`;
    if (commitsBody) commitsBody.innerHTML = "";
    return;
  }

  currentRepoRoot = data.repoRoot;
  if (pathInp) pathInp.value = data.repoRoot;
  if (brSel) {
    brSel.innerHTML = (data.branches || [])
      .map((b) => `<option value="${escapeHtml(b)}" ${b === data.branch ? "selected" : ""}>${escapeHtml(b)}</option>`)
      .join("");
  }

  const changes = data.changes || [];
  if (changesList) {
    if (changes.length === 0) {
      changesList.innerHTML = `<div class="empty">${t("gitCleanTree")}</div>`;
    } else {
      changesList.innerHTML = "";
      for (const ch of changes) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-sm";
        btn.style.cssText = "justify-content:flex-start;text-align:left;font-family:monospace;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;";
        btn.innerHTML = `<span class="perm-badge" style="margin-right:6px;">${escapeHtml(ch.code || "M")}</span><span>${escapeHtml(ch.path)}</span>`;
        btn.addEventListener("click", async () => {
          const dr = await fetch(apiUrl(`/api/git/diff?path=${encodeURIComponent(currentRepoRoot)}&file=${encodeURIComponent(ch.path)}`), { headers: apiHeaders() });
          const dout = await dr.json().catch(() => ({}));
          const diffEl = document.getElementById("git-diff-view");
          if (diffEl) diffEl.innerHTML = formatDiffHtml(dout.diff || "");
        });
        changesList.appendChild(btn);
      }
    }
  }

  if (commitsBody) {
    const commits = data.commits || [];
    commitsBody.innerHTML = commits.length
      ? commits
          .map(
            (c) => `<tr>
              <td><code>${escapeHtml(c.hash)}</code></td>
              <td>${escapeHtml(c.message)}</td>
              <td>${escapeHtml(c.author)}</td>
              <td style="color:var(--muted);white-space:nowrap;">${escapeHtml(c.relDate)}</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="empty">-</td></tr>`;
  }

  const ghEl = document.getElementById("git-gh-info");
  if (ghEl) {
    if (!data.githubSlug) {
      ghEl.innerHTML = `<div class="subtitle-inline">Remote: <code>${escapeHtml(data.remoteUrl || "-")}</code></div>`;
    } else {
      ghEl.innerHTML = `<div class="subtitle-inline">GitHub: <strong>${escapeHtml(data.githubSlug)}</strong> (${t("loading")})</div>`;
      const ghr = await fetch(apiUrl(`/api/git/github?slug=${encodeURIComponent(data.githubSlug)}`), { headers: apiHeaders() });
      const gh = await ghr.json().catch(() => ({}));
      if (!gh.available) {
        ghEl.innerHTML = `<div><strong>🐙 ${escapeHtml(data.githubSlug)}</strong></div><div class="subtitle-inline" style="margin-top:4px;">${escapeHtml(gh.error || "Private/Offline")}</div>`;
      } else {
        const prs = (gh.pulls || []).map((p) => `<li>#${p.number} ${escapeHtml(p.title)}</li>`).join("") || `<li>${t("gitNone")}</li>`;
        const iss = (gh.issues || []).map((it) => `<li>#${it.number} ${escapeHtml(it.title)}</li>`).join("") || `<li>${t("gitNone")}</li>`;
        ghEl.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <strong>🐙 ${escapeHtml(gh.fullName || data.githubSlug)}</strong>
            <div style="display:flex;gap:6px;">
              <span class="perm-badge">★ ${gh.stars ?? 0}</span>
              <span class="perm-badge">⑂ ${gh.forks ?? 0}</span>
            </div>
          </div>
          <div class="subtitle-inline" style="margin-bottom:8px;">${escapeHtml(gh.description || "")}</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;font-size:12px;">
            <div><strong>Pull Requests</strong><ul style="margin:4px 0 0 16px;padding:0;">${prs}</ul></div>
            <div><strong>Issues</strong><ul style="margin:4px 0 0 16px;padding:0;">${iss}</ul></div>
          </div>
        `;
      }
    }
  }
}
