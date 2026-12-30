import { t as tr } from "./i18n";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { folder } from "./files";
import { projectEnv } from "./env";
import { onSettings, settings } from "./settings";

const panel = document.querySelector<HTMLElement>("section")!;
let term: Terminal | undefined;
let running = false;
let ready: Promise<void> = Promise.resolve();

async function start(t: Terminal) {
  running = true;
  const onData = new Channel<ArrayBuffer>();
  // an empty message means the shell has exited
  onData.onmessage = (data) => {
    const bytes = new Uint8Array(data);
    if (bytes.length) return t.write(bytes);
    running = false;
    t.write(tr("\r\nThe shell exited. Press Enter for a new one.\r\n"));
  };
  try {
    const { vars, clean } = projectEnv();
    await invoke("term_start", { cols: t.cols, rows: t.rows, cwd: folder || null, env: vars, clean, onData });
  } catch (e) {
    running = false;
    t.write(tr("The terminal did not start: {0}\r\n", { 0: e }));
  }
}

function create() {
  const t = new Terminal({ fontFamily: "Cascadia Mono, Consolas, monospace", fontSize: settings.terminalFontSize, cursorBlink: settings.terminalCursorBlink, scrollback: 10_000, theme: { background: "#000000" } });
  const fit = new FitAddon();
  t.loadAddon(fit);
  const box = document.querySelector<HTMLElement>("#term-box")!;
  t.open(box);
  onSettings(() => {
    t.options.fontSize = settings.terminalFontSize;
    t.options.cursorBlink = settings.terminalCursorBlink;
    if (box.clientHeight > 40) fit.fit();
  });
  // Ctrl+C copies a selection; without one it interrupts the command as usual
  t.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown" || !e.ctrlKey) return true;
    if (e.code === "KeyC" && t.hasSelection()) {
      navigator.clipboard.writeText(t.getSelection()).catch(console.error);
      t.clearSelection();
      return false;
    }
    if (e.code === "KeyV") return false; // the browser performs the paste
    return true;
  });
  box.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    t.options.fontSize = Math.max(9, Math.min(28, (t.options.fontSize ?? 14) - Math.sign(e.deltaY)));
    fit.fit();
  }, { passive: false });
  const tools = document.createElement("div");
  tools.className = "term-tools";
  for (const [label, run] of [[tr("Clear"), () => t.clear()], [tr("Restart"), restartTerminal], [tr("Hide"), toggleTerminal]] as const) {
    const button = Object.assign(document.createElement("button"), { textContent: label, onclick: () => { run(); if (!panel.classList.contains("off")) t.focus(); } });
    tools.append(button);
  }
  panel.append(tools);
  t.onData((data) => {
    if (running) invoke("term_write", { data }).catch(console.error);
    else if (data === "\r") ready = start(t);
  });
  t.onResize(({ cols, rows }) => invoke("term_resize", { cols, rows }).catch(console.error));
  new ResizeObserver(() => { if (box.clientHeight > 40) fit.fit(); }).observe(box);
  return t;
}

function openTerminal() {
  panel.classList.remove("off");
  // the shell starts when the panel is first opened and fully expanded
  if (!term) {
    term = create();
    ready = new Promise((resolve) => setTimeout(() => start(term!).then(resolve), 250));
  } else if (!running) {
    ready = start(term);
  }
  term.focus();
}

export function toggleTerminal() {
  if (panel.classList.contains("off")) openTerminal();
  else panel.classList.add("off");
}

/** New shell with the current project variables. */
export function restartTerminal() {
  panel.classList.remove("off");
  if (!term) return openTerminal();
  term.reset();
  ready = start(term);
}

export async function runInTerminal(command: string) {
  openTerminal();
  await ready;
  if (running) await invoke("term_write", { data: `${command}\r` }).catch(console.error);
}
