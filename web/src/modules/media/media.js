// ============================================================
// Module: HTML5 Media & Image Preview
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { openWindow } from "../../core/windowManager.js";
import { inspectFile } from "../inspector/inspector.js";

const IMG_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "ogv"]);

let mediaZoom = 1;
let mediaRotate = 0;
let mediaCurrentPath = null;

export function initMediaModule() {
  const toolbar = createToolbar({
    id: "media-toolbar",
    groups: [
      {
        items: [
          { type: "button", id: "media-zoom-out", className: "btn btn-sm", text: "−", onClick: () => { mediaZoom = Math.max(0.2, mediaZoom - 0.2); updateMediaTransform(); } },
          { type: "button", id: "media-zoom-reset", className: "btn btn-sm", text: "100%", onClick: () => { mediaZoom = 1; mediaRotate = 0; updateMediaTransform(); } },
          { type: "button", id: "media-zoom-in", className: "btn btn-sm", text: "+", onClick: () => { mediaZoom = Math.min(4, mediaZoom + 0.2); updateMediaTransform(); } },
          { type: "button", id: "media-rotate", className: "btn btn-sm", text: "↻ 90°", onClick: () => { mediaRotate = (mediaRotate + 90) % 360; updateMediaTransform(); } },
        ],
      },
      {
        items: [
          { type: "span", id: "media-dims", className: "subtitle-inline" },
          {
            type: "button",
            id: "media-open-inspector",
            className: "btn btn-sm",
            text: "Hex / SHA",
            i18n: "openInInspector",
            onClick: () => {
              if (mediaCurrentPath) inspectFile(mediaCurrentPath);
            },
          },
        ],
      },
    ],
  });

  createOsWindow({
    id: "win-media",
    title: "Önizleme",
    titleI18n: "mediaTitle",
    titleId: "media-title",
    geometry: { top: 72, left: 220, width: 640, height: 480 },
    toolbar,
    body: `<div id="media-stage" class="media-stage"></div>`,
    onClose: () => {
      const stage = document.getElementById("media-stage");
      if (stage) stage.innerHTML = "";
    },
  });
}

export function openFileByType(path) {
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (IMG_EXTS.has(ext) || AUDIO_EXTS.has(ext) || VIDEO_EXTS.has(ext)) {
    openMediaPreview(path, ext);
  } else {
    inspectFile(path);
  }
}

export function openMediaPreview(path, ext) {
  mediaCurrentPath = path;
  mediaZoom = 1;
  mediaRotate = 0;
  openWindow("win-media");
  const name = path.split("/").pop();
  document.getElementById("media-title").textContent = `${name} — ${t("mediaTitle")}`;
  const stage = document.getElementById("media-stage");
  const dimsEl = document.getElementById("media-dims");
  const url = apiUrl(`/api/file?path=${encodeURIComponent(path)}`);

  const isImg = IMG_EXTS.has(ext);
  ["media-zoom-out", "media-zoom-reset", "media-zoom-in", "media-rotate"].forEach((id) => {
    document.getElementById(id).style.display = isImg ? "inline-flex" : "none";
  });
  dimsEl.textContent = "";
  stage.innerHTML = "";

  if (isImg) {
    const img = document.createElement("img");
    img.className = "media-img";
    img.src = url;
    img.alt = name;
    img.onload = () => {
      dimsEl.textContent = `${img.naturalWidth} × ${img.naturalHeight} px`;
    };
    stage.appendChild(img);
  } else if (VIDEO_EXTS.has(ext)) {
    const vid = document.createElement("video");
    vid.className = "media-video";
    vid.controls = true;
    vid.autoplay = true;
    vid.src = url;
    stage.appendChild(vid);
  } else if (AUDIO_EXTS.has(ext)) {
    const label = document.createElement("div");
    label.style.fontSize = "13px";
    label.style.color = "#e6edf3";
    label.textContent = name;
    const aud = document.createElement("audio");
    aud.className = "media-audio";
    aud.controls = true;
    aud.autoplay = true;
    aud.src = url;
    stage.append(label, aud);
  }
}

function updateMediaTransform() {
  const img = document.querySelector("#media-stage .media-img");
  if (!img) return;
  img.style.transform = `scale(${mediaZoom}) rotate(${mediaRotate}deg)`;
  document.getElementById("media-zoom-reset").textContent = `${Math.round(mediaZoom * 100)}%`;
}
