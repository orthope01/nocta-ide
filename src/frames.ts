import { t } from "./i18n";
//! Frame animation without wasted memory: PNGs stay compressed, only nearby frames are decoded.

import { invoke } from "@tauri-apps/api/core";
import { REPO } from "./repo";

const AHEAD = 12;

/** Frames of a downloaded pack for the loader or the idle logo; null means use the built-in ones. */
async function packBlobs(dir: string) {
  const kind = /^(load|idle)/.exec(dir)?.[1];
  const pack = kind && localStorage.getItem(`nocta-${kind}-pack`);
  if (!pack || pack === "default") return null;
  try {
    const id = `${pack}-${kind}`;
    const count = await invoke<number>("splash_pack", { repo: REPO, pack: id });
    return await Promise.all(Array.from({ length: count }, async (_, index) =>
      new Blob([await invoke<ArrayBuffer>("splash_frame", { pack: id, index })], { type: "image/png" })));
  } catch (e) {
    console.error(e);
    return null;
  }
}

export async function openFrames(dir: string, count: number) {
  const blobs = (await packBlobs(dir)) ?? await Promise.all(Array.from({ length: count }, async (_, i) => {
    const response = await fetch(`/${dir}/${String(i).padStart(3, "0")}.png`);
    if (!response.ok) throw new Error(t("Missing frame {0}/{1}", { 0: dir, 1: i }));
    return response.blob();
  }));
  const ready = new Map<number, ImageBitmap>();
  const pending = new Map<number, Promise<void>>();
  let from = 0;
  let closed = false;

  const decode = (i: number) => {
    if (ready.has(i)) return Promise.resolve();
    let job = pending.get(i);
    if (!job) {
      job = createImageBitmap(blobs[i]).then((bitmap) => {
        // the frame may already be behind by the time it is decoded
        if (closed || i < from) bitmap.close();
        else ready.set(i, bitmap);
      }).finally(() => pending.delete(i));
      pending.set(i, job);
    }
    return job;
  };

  /** Moves the window to frame i: past frames are freed, next ones are decoded ahead. */
  const seek = (i: number) => {
    from = i;
    for (const [index, bitmap] of ready) {
      if (index < i) {
        bitmap.close();
        ready.delete(index);
      }
    }
    const jobs: Promise<void>[] = [];
    for (let n = i; n < Math.min(count, i + AHEAD); n++) jobs.push(decode(n));
    return Promise.all(jobs);
  };

  await seek(0);
  return {
    seek,
    /** undefined if the frame is not ready: the previous one stays on the canvas. */
    get: (i: number) => ready.get(i),
    close() {
      closed = true;
      ready.forEach((bitmap) => bitmap.close());
      ready.clear();
    },
  };
}

export type Frames = Awaited<ReturnType<typeof openFrames>>;

/** Plays a frame set once; alive() === false aborts and frees memory. */
export async function playOnce(canvas: HTMLCanvasElement, dir: string, count: number, fps: number, alive: () => boolean) {
  const frames = await openFrames(dir, count);
  const ctx = canvas.getContext("2d")!;
  try {
    await new Promise<void>((done, fail) => {
      let start: number | undefined;
      let finished = false;
      const finish = (error?: unknown) => {
        finished = true;
        if (error) fail(error);
        else done();
      };
      const tick = (now: number) => {
        if (finished) return;
        if (!alive()) return finish();
        start ??= now;
        const i = Math.min(count - 1, Math.floor(((now - start) / 1000) * fps));
        frames.seek(i).catch(finish);
        const frame = frames.get(i);
        if (frame) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(frame, 0, 0);
        }
        if (i < count - 1 || !frame) requestAnimationFrame(tick);
        else finish();
      };
      requestAnimationFrame(tick);
    });
  } finally {
    frames.close();
  }
}
