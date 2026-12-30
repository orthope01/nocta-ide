import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { emergencySave } from "./files";
import { $, say } from "./ui";

/** Share of script memory in use: available only in Chromium. */
function heap() {
  const m = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  return m ? m.usedJSHeapSize / m.jsHeapSizeLimit : 0;
}

let last = "";
function report(error: unknown) {
  const text = error instanceof Error ? `${error.name}: ${error.message} ${error.stack ?? ""}` : String(error);
  // the editor cancels requests routinely, this is not an error
  if (text === last || text.startsWith("Canceled")) return;
  last = text;
  invoke("wd_error", { message: text.slice(0, 600) }).catch(() => {});
}

let saving: Promise<void> | undefined;

export function initWatchdog() {
  addEventListener("error", (e) => report(e.error ?? `${e.message} ${e.filename}:${e.lineno}`));
  addEventListener("unhandledrejection", (e) => report(e.reason));
  listen("wd-ping", () => { invoke("wd_beat", { heap: heap() }).catch(() => {}); });
  listen<string>("wd-mem", (e) => { $("#st-mem").textContent = t("RAM {0} MB", { 0: e.payload }); });
  listen<string>("wd-note", (e) => say(e.payload));
  listen<string>("wd-save", (e) => {
    say(t("Low memory, saving everything ({0})", { 0: e.payload }));
    saving ??= emergencySave()
      .catch((error) => { report(error); return false; })
      .then((ok) => invoke<void>("wd_saved", { ok }))
      .finally(() => { saving = undefined; });
  });
}
