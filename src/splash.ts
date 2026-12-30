import { initLog } from "./log";
import { REPO } from "./repo";
import { t, tm } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openFrames, playOnce } from "./frames";

initLog();

const FRAMES = 200;
const DRAW_MS = 3300; // about 60 fps
const HOLD_MS = 600;
const FADE_MS = 4000;

const ctx = document.querySelector<HTMLCanvasElement>("#logo")!.getContext("2d")!;
const fill = document.querySelector<HTMLElement>("#bar i")!;
const panel = document.querySelector<HTMLElement>("#load")!;
const title = document.querySelector<HTMLElement>("#load-title")!;
const percent = document.querySelector<HTMLElement>("#load-percent")!;
const detail = document.querySelector<HTMLElement>("#load-detail")!;
const nav = document.querySelector<HTMLElement>("nav")!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function playPack(pack: string) {
  const count = await invoke<number>("splash_pack", { repo: REPO, pack });
  const files = await Promise.all(Array.from({ length: count }, (_, index) => invoke<ArrayBuffer>("splash_frame", { pack, index })));
  // frames are decoded one at a time, so a long pack does not fill the memory
  ctx.globalCompositeOperation = "copy";
  for (const bytes of files) {
    const [frame] = await Promise.all([createImageBitmap(new Blob([bytes], { type: "image/png" })), sleep(33)]);
    ctx.drawImage(frame, 0, 0);
    frame.close();
  }
}

// the frame number is computed from time in step with the screen
async function playLogo() {
  const pack = localStorage.getItem("nocta-splash-pack");
  if (pack && pack !== "default") {
    try { return await playPack(pack); } catch (e) { console.error(e); } // fall back to the built-in logo
  }
  const frames = await openFrames("frames", FRAMES);
  try {
    await new Promise<void>((done, fail) => {
      let start: number | undefined;
      let stopped = false;
      const tick = (now: number) => {
        if (stopped) return;
        start ??= now;
        const t = Math.min((now - start) / DRAW_MS, 1);
        const i = Math.round(t * (FRAMES - 1));
        frames.seek(i).catch((e) => { stopped = true; fail(e); });
        const current = frames.get(i);
        if (current) {
          // frames are shown as is, without blending neighbours: otherwise motion doubles
          ctx.globalCompositeOperation = "copy";
          ctx.drawImage(current, 0, 0);
        }
        if (t < 1 || !current) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
  } finally {
    frames.close();
  }
}

function startupSound() {
  try {
    if (JSON.parse(localStorage.getItem("nocta.settings") ?? "{}").startupSound === false) return;
  } catch { /* sound is on by default */ }
  invoke("play_startup").catch(console.error);
}
startupSound();

const intro = playLogo().catch(async (e) => {
  console.error(e);
  const img = Object.assign(new Image(), { src: `/frames/${FRAMES - 1}.png` });
  await img.decode();
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(img, 0, 0);
});

let leaving = false;
// the logo is drawn, holds, fades for 4 seconds to zero, and only then the IDE opens
async function openMain() {
  if (leaving) return;
  leaving = true;
  await intro.catch(() => {});
  await sleep(HOLD_MS);
  await document.body.animate({ opacity: [1, 0] }, { duration: FADE_MS, easing: "linear", fill: "forwards" }).finished;
  await invoke("open_main");
}

type Progress = { name: string; index: number; count: number; total: number; done: number; size: number; stage: string };
const NAMES: Record<string, string> = { node: "Node.js", git: "Git", ripgrep: "ripgrep", "rust-analyzer": "rust-analyzer", clangd: t("clangd (C and C++)"), pyright: "Pyright (Python)", copilot: "GitHub Copilot", python: "Python", "llvm-mingw": t("C and C++ compiler") };
const STAGES: Record<string, string> = { search: t("looking for the latest version"), download: t("downloading"), unpack: t("unpacking"), npm: t("installing with npm"), done: t("done"), retry: t("failed, retrying") };
const mb = (bytes: number) => (bytes / 1048576).toFixed(1);

// while something downloads, three different splashes play in turn
const loader = document.querySelector<HTMLCanvasElement>("#loader")!;
let loading = false;
async function startLoader() {
  if (loading) return;
  try {
    if (JSON.parse(localStorage.getItem("nocta.settings") ?? "{}").animations === false) return;
  } catch { /* animations are on by default */ }
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  loading = true;
  loader.hidden = false;
  try {
    for (let n = 0; loading; n++) await playOnce(loader, `load${(n % 3) + 1}`, 90, 30, () => loading);
  } catch (e) {
    console.error(e); // without the animation, loading continues as usual
  }
  loader.hidden = true;
}

// the panel appears only if something is missing
function show(p: Progress) {
  panel.hidden = false;
  void startLoader();
  panel.classList.remove("failed");
  panel.classList.toggle("busy", p.stage === "search" || p.stage === "npm" || p.stage === "unpack" || p.stage === "retry");
  title.textContent = t("{name} — {index} of {count}", { name: NAMES[p.name] ?? p.name, index: p.index, count: p.count });
  percent.textContent = `${Math.floor(p.total * 100)}%`;
  const size = p.stage === "download" && p.size ? ` · ${t("{done} of {size} MB", { done: mb(p.done), size: mb(p.size) })}` : "";
  detail.textContent = `${STAGES[p.stage] ?? p.stage}${size}`;
  fill.style.clipPath = `inset(0 ${100 - p.total * 100}% 0 0 round 99px)`;
}

async function boot() {
  nav.hidden = true;
  try {
    await invoke("bootstrap");
    loading = false;
    await openMain();
  } catch (e) {
    loading = false;
    console.error(e);
    nav.hidden = false; // details in tools/boot.log
    panel.hidden = false;
    panel.classList.remove("busy");
    panel.classList.add("failed");
    title.textContent = t("Some downloads failed");
    percent.textContent = "";
    detail.textContent = detail.title = tm(String(e));
  }
}

document.querySelector<HTMLElement>("#retry")!.onclick = boot;
document.querySelector<HTMLElement>("#skip")!.onclick = openMain;
listen<Progress>("boot", (e) => show(e.payload)).then(boot);
