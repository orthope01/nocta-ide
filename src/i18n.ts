// Translations are keyed by the English source text; {name} marks a placeholder.
import { invoke } from "@tauri-apps/api/core";
import en from "./locales/en.json";
import ja from "./locales/ja.json";
import ru from "./locales/ru.json";
import zh from "./locales/zh.json";

export const LANGUAGE_KEY = "nocta-language";
type Tables = Record<string, Record<string, string>>;
const bundled: Tables = { en, ru, zh, ja };
const CACHE = "nocta-locales";

function cached(): Tables {
  try { return JSON.parse(localStorage.getItem(CACHE) ?? "{}") ?? {}; } catch { return {}; }
}

const merge = (files: Tables): Tables =>
  Object.fromEntries(Object.entries(bundled).map(([id, table]) => [id, { ...table, ...files[id] }]));

// The files in settings/locales are read asynchronously, so the last copy is cached for startup.
const all = merge(cached());

/** Interface language, also used to format dates. */
export const locale = localStorage.getItem(LANGUAGE_KEY) ?? "en";
export const dictionary = all[localStorage.getItem(LANGUAGE_KEY) ?? "en"] ?? en;

export const t = (text: string, vars: Record<string, unknown> = {}) =>
  (dictionary[text] ?? text).replace(/\{(\w+)\}/g, (match, key) => String(vars[key] ?? match));

invoke<Tables>("locale_sync", { defaults: bundled }).then((files) => {
  const next = merge(files)[locale] ?? en;
  const changed = Object.entries(next).some(([key, value]) => dictionary[key] !== value);
  localStorage.setItem(CACHE, JSON.stringify(files));
  // Only the main window reloads; the splash window just fills the cache.
  if (changed && document.querySelector("#st-msg")) location.reload();
}).catch(console.error);

/** Maps a title saved in any interface language to the current one, so saved shortcuts keep working. */
export function retitle(title: string) {
  for (const table of Object.values(all)) {
    const key = Object.keys(table).find((k) => table[k] === title);
    if (key) return t(key);
  }
  return t(title);
}

/** Translates a finished message, such as an error from Rust, including ones with {placeholders}. */
export function tm(message: string) {
  if (dictionary[message]) return dictionary[message];
  for (const key of Object.keys(dictionary).filter((k) => k.includes("{"))) {
    const names: string[] = [];
    const pattern = key.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\w+)\}/g, (_, name) => (names.push(name), "(.+)"));
    const found = message.match(new RegExp(`^${pattern}$`));
    if (found) return t(key, Object.fromEntries(names.map((name, i) => [name, found[i + 1]])));
  }
  return message;
}

// Static markup only: must run before project content is added to the page.
for (const node of document.body.querySelectorAll("*")) {
  for (const name of ["title", "aria-label"]) {
    const value = node.getAttribute(name);
    if (value) node.setAttribute(name, t(value));
  }
  for (const child of node.childNodes) {
    const text = child.nodeType === 3 ? child.textContent?.trim() : "";
    if (text) child.textContent = t(text);
  }
}
