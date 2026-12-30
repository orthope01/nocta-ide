import { t } from "./i18n";
//! Image, video, audio and PDF viewer in a tab.
import { convertFileSrc } from "@tauri-apps/api/core";
import { $, baseName, el, say } from "./ui";

const KINDS = {
  image: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"],
  video: ["mp4", "webm", "ogv", "mov", "m4v", "mkv"],
  audio: ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"],
  pdf: ["pdf"],
} as const;

export function mediaKind(path: string) {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return (Object.keys(KINDS) as (keyof typeof KINDS)[]).find((kind) => (KINDS[kind] as readonly string[]).includes(ext));
}

let current = "";

/** An empty path removes the viewer and stops playback. */
export function showMedia(path: string) {
  const box = $("#viewer");
  box.hidden = !path;
  if (path === current) return;
  current = path;
  const old = box.querySelector<HTMLMediaElement>("video,audio");
  if (old) {
    // pausing is not enough: decoder and buffer are freed only after resetting the source
    old.onerror = null;
    old.pause();
    old.removeAttribute("src");
    old.load();
  }
  box.replaceChildren();
  const kind = path && mediaKind(path);
  if (!kind) return;
  const src = convertFileSrc(path);
  const info = el("p", "note", baseName(path));
  const failed = () => { info.textContent = t("{0}: WebView2 cannot open this format or codec", { 0: baseName(path) }); };
  const stage = el("div", "stage");
  if (kind === "image") {
    const img = Object.assign(el("img", "fit"), { src, alt: baseName(path) });
    let scale = 1;
    const resize = () => {
      img.classList.remove("fit");
      img.style.width = `${img.naturalWidth * scale}px`;
    };
    img.onload = () => { info.textContent = t("{0} · {1} × {2} · click: 1:1, Ctrl+wheel: zoom", { 0: baseName(path), 1: img.naturalWidth, 2: img.naturalHeight }); };
    img.onerror = failed;
    img.onclick = () => {
      if (img.classList.contains("fit")) {
        scale = 1;
        resize();
      } else {
        img.classList.add("fit");
        img.style.width = "";
      }
    };
    stage.onwheel = (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (img.classList.contains("fit")) scale = img.clientWidth / (img.naturalWidth || 1);
      scale = Math.min(16, Math.max(0.05, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      resize();
    };
    stage.append(img);
  } else if (kind === "pdf") {
    stage.append(Object.assign(el("iframe"), { src, title: baseName(path) }));
  } else {
    const player = Object.assign(el(kind), { src, controls: true });
    player.onerror = () => { failed(); say(t("The file does not play")); };
    stage.append(player);
  }
  box.append(info, stage);
}
