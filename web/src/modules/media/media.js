// ============================================================
// Module: HTML5 Media, Image & PDF Preview (PDF.js)
// ============================================================
import { createOsWindow } from "../../components/OsWindow.js";
import { createToolbar } from "../../components/Toolbar.js";
import { apiUrl } from "../../core/api.js";
import { t } from "../../core/i18n.js";
import { openWindow } from "../../core/windowManager.js";
import { inspectFile } from "../inspector/inspector.js";
import { openOfficeFile } from "../office/office.js";

const OFFICE_EXTS = new Set(["csv", "tsv", "xlsx", "docx"]);

const IMG_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "ogv"]);
const PDF_EXTS = new Set(["pdf"]);

let mediaZoom = 1;
let mediaRotate = 0;
let mediaCurrentPath = null;
let mediaIsPdf = false;
let pdfDoc = null;
let pdfPageNum = 1;
let pdfRendering = false;

export function initMediaModule() {
  const toolbar = createToolbar({
    id: "media-toolbar",
    groups: [
      {
        items: [
          { type: "button", id: "media-zoom-out", className: "btn btn-sm", text: "−", onClick: () => { mediaZoom = Math.max(0.4, mediaZoom - 0.2); applyZoomChange(); } },
          { type: "button", id: "media-zoom-reset", className: "btn btn-sm", text: "100%", onClick: () => { mediaZoom = 1; mediaRotate = 0; applyZoomChange(); } },
          { type: "button", id: "media-zoom-in", className: "btn btn-sm", text: "+", onClick: () => { mediaZoom = Math.min(4, mediaZoom + 0.2); applyZoomChange(); } },
          { type: "button", id: "media-rotate", className: "btn btn-sm", text: "↻ 90°", onClick: () => { mediaRotate = (mediaRotate + 90) % 360; updateMediaTransform(); } },
          { type: "button", id: "media-pdf-prev", className: "btn btn-sm", text: "◀", hidden: true, onClick: () => changePdfPage(-1) },
          { type: "span", id: "media-pdf-page", className: "subtitle-inline" },
          { type: "button", id: "media-pdf-next", className: "btn btn-sm", text: "▶", hidden: true, onClick: () => changePdfPage(1) },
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
    geometry: { top: 72, left: 220, width: 680, height: 520 },
    toolbar,
    body: `<div id="media-stage" class="media-stage"></div>`,
    onClose: () => {
      const stage = document.getElementById("media-stage");
      if (stage) stage.innerHTML = "";
      pdfDoc = null;
    },
  });
}

export function openFileByType(path) {
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (OFFICE_EXTS.has(ext)) {
    openOfficeFile(path);
  } else if (IMG_EXTS.has(ext) || AUDIO_EXTS.has(ext) || VIDEO_EXTS.has(ext) || PDF_EXTS.has(ext)) {
    openMediaPreview(path, ext);
  } else {
    inspectFile(path);
  }
}

export async function openMediaPreview(path, ext) {
  mediaCurrentPath = path;
  mediaZoom = 1;
  mediaRotate = 0;
  pdfDoc = null;
  pdfPageNum = 1;
  openWindow("win-media");
  const name = path.split("/").pop();
  document.getElementById("media-title").textContent = `${name} — ${t("mediaTitle")}`;
  const stage = document.getElementById("media-stage");
  const dimsEl = document.getElementById("media-dims");
  const pdfPageEl = document.getElementById("media-pdf-page");
  const url = apiUrl(`/api/file?path=${encodeURIComponent(path)}`);

  const isImg = IMG_EXTS.has(ext);
  mediaIsPdf = PDF_EXTS.has(ext);

  ["media-zoom-out", "media-zoom-reset", "media-zoom-in"].forEach((id) => {
    document.getElementById(id).style.display = isImg || mediaIsPdf ? "inline-flex" : "none";
  });
  document.getElementById("media-rotate").style.display = isImg ? "inline-flex" : "none";
  document.getElementById("media-pdf-prev").style.display = mediaIsPdf ? "inline-flex" : "none";
  document.getElementById("media-pdf-next").style.display = mediaIsPdf ? "inline-flex" : "none";
  document.getElementById("media-zoom-reset").textContent = "100%";
  pdfPageEl.textContent = "";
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
  } else if (mediaIsPdf) {
    if (!window.pdfjsLib) {
      const frame = document.createElement("iframe");
      frame.src = url;
      frame.style.width = "100%";
      frame.style.height = "100%";
      frame.style.border = "none";
      stage.appendChild(frame);
      return;
    }
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
    stage.innerHTML = `<div class="empty">${t("loading")}</div>`;
    try {
      pdfDoc = await window.pdfjsLib.getDocument(url).promise;
      await renderPdfPage(1);
    } catch (err) {
      stage.innerHTML = `<div class="empty">PDF error: ${err.message}</div>`;
    }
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

async function renderPdfPage(num) {
  if (!pdfDoc || pdfRendering) return;
  pdfRendering = true;
  try {
    pdfPageNum = Math.max(1, Math.min(num, pdfDoc.numPages));
    const page = await pdfDoc.getPage(pdfPageNum);
    const cssScale = 1.25 * mediaZoom;
    const dpr = window.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: cssScale * dpr });
    const cssViewport = page.getViewport({ scale: cssScale });

    const stage = document.getElementById("media-stage");
    stage.innerHTML = "";
    const canvas = document.createElement("canvas");
    canvas.className = "media-pdf-canvas";
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(cssViewport.width)}px`;
    canvas.style.height = `${Math.floor(cssViewport.height)}px`;
    stage.appendChild(canvas);

    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    document.getElementById("media-pdf-page").textContent = `${pdfPageNum} / ${pdfDoc.numPages}`;
    document.getElementById("media-dims").textContent = `${Math.round(cssViewport.width)} × ${Math.round(cssViewport.height)} px`;
  } finally {
    pdfRendering = false;
  }
}

function changePdfPage(delta) {
  if (!pdfDoc) return;
  const next = pdfPageNum + delta;
  if (next >= 1 && next <= pdfDoc.numPages) renderPdfPage(next);
}

function applyZoomChange() {
  document.getElementById("media-zoom-reset").textContent = `${Math.round(mediaZoom * 100)}%`;
  if (mediaIsPdf && pdfDoc) {
    renderPdfPage(pdfPageNum);
  } else {
    updateMediaTransform();
  }
}

function updateMediaTransform() {
  const img = document.querySelector("#media-stage .media-img");
  if (!img) return;
  img.style.transform = `scale(${mediaZoom}) rotate(${mediaRotate}deg)`;
  document.getElementById("media-zoom-reset").textContent = `${Math.round(mediaZoom * 100)}%`;
}
