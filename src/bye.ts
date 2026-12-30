//! Exit animation: public/bye frames while settings and session are saved.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writeConfig } from "./config";
import { openFrames, type Frames } from "./frames";
import { settings } from "./settings";
import { $, el } from "./ui";

const FRAMES = 200;
/** NOCTA holds until this frame, then melts, pools and bursts into BYE. */
const SPLIT = 30;
const FPS = 60;
/** Frames are twice the on-screen size: no blur at Windows scaling up to 200%. */
const WIDTH = 1280;
const HEIGHT = 720;

function play(ctx: CanvasRenderingContext2D, frames: Frames, from: number, to: number) {
  return new Promise<void>((done, fail) => {
    let start: number | undefined;
      let stopped = false;
    const tick = (now: number) => {
      if (stopped) return;
        start ??= now;
      const i = Math.min(to - 1, from + Math.floor(((now - start) / 1000) * FPS));
      frames.seek(i).catch((e) => { stopped = true; fail(e); });
      const frame = frames.get(i);
      if (frame) {
        ctx.clearRect(0, 0, WIDTH, HEIGHT);
        ctx.drawImage(frame, 0, 0);
      }
      if (i < to - 1 || !frame) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  });
}

export async function goodbye() {
  const win = getCurrentWindow();
  const saving = Promise.all([
    writeConfig("settings.json", JSON.stringify(settings, null, 2)),
    writeConfig("session.json", localStorage.getItem("nocta.session") ?? "{}"),
  ]).catch(console.error);
  try {
    if (!settings.animations) return;
    const frames = await openFrames("bye", FRAMES);
    await $("#app").animate({ opacity: [1, 0] }, { duration: 220, fill: "forwards" }).finished;
    $("#app").style.visibility = "hidden";
    await win.center();
    const canvas = Object.assign(el("canvas"), { width: WIDTH, height: HEIGHT });
    canvas.style.cssText = "position:fixed;inset:0;margin:auto;width:640px;height:360px;z-index:20;filter:drop-shadow(0 1px 2px #000b)";
    document.body.append(canvas);
    const ctx = canvas.getContext("2d")!;
    await play(ctx, frames, 0, SPLIT);
    // NOCTA holds until everything is saved
    await saving;
    await play(ctx, frames, SPLIT, FRAMES);
    frames.close();
  } catch (e) {
    console.error(e); // the animation must not block closing
  } finally {
    await saving;
  }
}
