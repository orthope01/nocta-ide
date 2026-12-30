// Everything that goes wrong in the interface is written to settings/logs/nocta.log.
import { invoke } from "@tauri-apps/api/core";

let last = "";
export function log(level: "info" | "warn" | "error", ...parts: unknown[]) {
  const message = parts.map((p) => (p instanceof Error ? `${p.name}: ${p.message} ${p.stack ?? ""}` : String(p))).join(" ");
  if (message === last || message.startsWith("Canceled")) return; // repeats and routine editor cancellations
  last = message;
  invoke("log_write", { level, message: message.slice(0, 2000) }).catch(() => {});
}

export function initLog() {
  for (const level of ["warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => { original(...args); log(level, ...args); };
  }
  addEventListener("error", (e) => log("error", e.error ?? `${e.message} ${e.filename}:${e.lineno}`));
  addEventListener("unhandledrejection", (e) => log("error", "unhandled:", e.reason));
}
