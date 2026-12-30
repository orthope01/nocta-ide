import { retitle, t } from "./i18n";
//! Key bindings: defaults, keys.json and the editor. Changes apply immediately.
import { invoke } from "@tauri-apps/api/core";
import { writeConfig } from "./config";
import type { Command } from "./palette";
import { el, overlay, say } from "./ui";

/** keys.json: {"Ctrl+Alt+S": "<command title>"}. An empty title disables a default binding. */
type Keys = Record<string, string>;

const NAMES: Record<string, string> = { Backquote: "`", Comma: ",", Period: ".", Equal: "=", Minus: "-", Backslash: "\\", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]" };
// the editor or debugger handles these itself: they must not be intercepted by default
const NATIVE = new Set(["F2", "F12"]);
const RESERVED = new Set(["F6", "Shift+F6", "F9", "F10", "F11", "Shift+F11"]);

let commands: Command[] = [];
let user: Keys = {};
let broken = "";
let active = new Map<string, Command>();
let recording = false;
const defaults = new Map<string, string>();

function combo(mods: { ctrl: boolean; shift: boolean; alt: boolean }, key: string) {
  return [mods.ctrl && "Ctrl", mods.shift && "Shift", mods.alt && "Alt", key].filter(Boolean).join("+");
}

/** Normalizes an entry from the file: modifier order and case do not matter. */
function normalize(text: string) {
  const parts = text.split("+").map((p) => p.trim()).filter(Boolean);
  const last = text.trim().endsWith("++") ? "=" : parts.pop() ?? "";
  const has = (m: string) => parts.some((p) => p.toLowerCase() === m);
  return combo({ ctrl: has("ctrl"), shift: has("shift"), alt: has("alt") }, /^([a-z]|f\d+)$/i.test(last) ? last.toUpperCase() : last);
}

function fromEvent(e: KeyboardEvent) {
  if (["Control", "Shift", "Alt", "Meta", "AltGraph"].includes(e.key)) return "";
  const key = NAMES[e.code] ?? e.code.replace(/^(Key|Digit)/, "");
  return combo({ ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey }, key);
}

function parse(text: string): Keys {
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(t('expected an object {"shortcut": "command"}'));
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string").map(([k, v]) => [normalize(k), v]));
}

function rebuild() {
  active = new Map();
  for (const [key, title] of new Map([...defaults, ...Object.entries(user)])) {
    const command = commands.find((c) => c.title === retitle(title));
    if (command) active.set(key, command);
  }
  // the palette and the editor show the active binding
  for (const c of commands) c.key = [...active].find(([, x]) => x === c)?.[0];
}

async function persist() {
  rebuild();
  await writeConfig("keys.json", JSON.stringify(user, null, 2));
  broken = "";
}

const boundTo = (title: string) => [...active].filter(([, c]) => c.title === title).map(([k]) => k);

function unbind(title: string) {
  for (const key of boundTo(title)) {
    if (defaults.has(key)) user[key] = "";
    else delete user[key];
  }
}

function reset(title: string) {
  for (const [key, value] of Object.entries(user)) {
    if (value === title || defaults.get(key) === title) delete user[key];
  }
}

export function editKeys() {
  let filter = "";
  let target: Command | undefined;
  let pending = "";
  const { box, close } = overlay(() => { recording = false; removeEventListener("keydown", record, true); });
  box.classList.add("keys-box");
  const search = Object.assign(el("input"), { ariaLabel: t("Command or shortcut"), spellcheck: false });
  const status = el("p", "note", broken ? t("Could not read keys.json ({error}). The first change will overwrite it.", { error: String(broken) }) : "");
  const list = el("div", "keys-list");
  const json = Object.assign(el("textarea"), { rows: 5, ariaLabel: t("JSON to move to another computer") });

  const save = () => persist().then(render, (e) => { status.textContent = t("Not saved: {error}", { error: String(e) }); });
  const button = (title: string, run: () => void) => Object.assign(el("button", "", title), { onclick: run });

  const stopRecording = (message: string) => {
    target = undefined;
    pending = "";
    recording = false;
    status.textContent = message;
    render();
  };

  function assign(command: Command, key: string) {
    unbind(command.title);
    user[key] = command.title;
    stopRecording(`${command.title}: ${key}`);
    save();
  }

  function record(e: KeyboardEvent) {
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return stopRecording(t("Cancelled"));
    if (e.key === "Enter" && pending) return assign(target, pending);
    const key = fromEvent(e);
    if (!key) return;
    if (!e.ctrlKey && !e.altKey && !/^F\d+$/.test(e.code)) {
      status.textContent = t("Use Ctrl, Alt or an F key, or typing will break");
      return;
    }
    if (RESERVED.has(key)) {
      status.textContent = t("{key} is used by the debugger", { key });
      return;
    }
    const other = active.get(key);
    if (other && other !== target) {
      pending = key;
      status.textContent = t("{key} is used by “{title}”. Enter to reassign, Esc to cancel", { key, title: t(other.title) });
    } else assign(target, key);
  }

  function render() {
    const q = filter.toLowerCase();
    list.replaceChildren(...commands.filter((c) => `${c.title} ${c.key ?? ""}`.toLowerCase().includes(q)).map((c) => {
      const change = button(target === c ? t("Press keys…") : t("Change"), () => {
        target = c;
        pending = "";
        recording = true;
        status.textContent = t("New shortcut for “{title}”, Esc to cancel", { title: t(c.title) });
        render();
      });
      const remove = button(t("Remove"), () => { unbind(c.title); save(); });
      remove.disabled = !c.key;
      const back = button(t("Reset"), () => { reset(c.title); save(); });
      back.disabled = !Object.entries(user).some(([k, v]) => retitle(v) === c.title || defaults.get(k) === c.title);
      return el("div", "keys-row", el("span", "", t(c.title)), el("kbd", "", c.key ?? ""), change, remove, back);
    }));
  }

  search.oninput = () => { filter = search.value; render(); };
  const tools = el("div", "keys-row",
    button(t("Reset all"), () => { user = {}; save(); }),
    button(t("Show JSON"), () => { json.value = JSON.stringify(user, null, 2); }),
    button(t("Apply JSON"), () => {
      try {
        user = parse(json.value);
        save();
        status.textContent = t("Applied");
      } catch (e) { status.textContent = t("Not applied: {error}", { error: e instanceof Error ? e.message : String(e) }); }
    }));
  box.append(el("h3", "", t("Keyboard shortcuts")), search, status, list, json, tools);
  addEventListener("keydown", record, true);
  render();
  search.focus();
}

export async function initKeys(all: Command[], extra: [string, string][]) {
  commands = all;
  for (const c of commands) {
    if (c.key && !NATIVE.has(c.key)) defaults.set(normalize(c.key), c.title);
  }
  for (const [key, title] of extra) defaults.set(normalize(key), title);
  addEventListener("keydown", (e) => {
    if (recording) return;
    const key = fromEvent(e);
    const command = active.get(key);
    if (!command) return;
    // in the terminal, shortcuts belong to the shell, except hiding the terminal
    if (key !== "Ctrl+`" && (e.target as HTMLElement).closest("section")) return;
    e.preventDefault();
    e.stopPropagation();
    if (!document.querySelector(".veil")) Promise.resolve(command.run()).catch((err) => say(`${command.title}: ${err}`));
  }, true);
  rebuild();
  try {
    const text = await invoke<string | null>("config_read", { name: "keys.json" });
    if (text) user = parse(text);
  } catch (e) {
    broken = e instanceof Error ? e.message : String(e);
    say(`keys.json: ${broken}`);
  }
  rebuild();
}
