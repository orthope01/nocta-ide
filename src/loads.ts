import { t } from "./i18n";
//! Background downloads: a bar on the right of the status bar.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { $, say } from "./ui";

type Progress = { name: string; index: number; count: number; total: number; stage: string };

export function hideLoad() {
  $("#st-load").hidden = true;
}

export function initLoads() {
  listen<Progress>("boot", ({ payload: p }) => {
    const box = $("#st-load");
    const percent = Math.floor(p.total * 100);
    box.hidden = p.stage === "done" && p.index === p.count;
    box.title = t("{0}: {1} of {2}", { 0: p.name, 1: p.index, 2: p.count });
    box.querySelector("small")!.textContent = `${p.name} ${percent}%`;
    box.querySelector<HTMLElement>("b")!.style.width = `${percent}%`;
  });
  listen("boot-done", hideLoad);
}

/** Fetches whatever is missing while the IDE is already open. */
export async function fetchMissing() {
  try {
    await invoke("bootstrap");
  } catch (e) {
    say(String(e));
  }
  hideLoad();
}
