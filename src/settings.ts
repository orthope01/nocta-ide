import { packSection } from "./packs-ui";
import { LANGUAGE_KEY } from "./i18n";
import { confirmBox } from "./ui";
import { t } from "./i18n";
import { $, el } from "./ui";

const defaults = {
  fontSize: 14,
  fontFamily: "Cascadia Code",
  ligatures: false,
  lineHeight: 0,
  tabSize: 4,
  insertSpaces: true,
  wordWrap: false,
  lineNumbers: "on",
  whitespace: "selection",
  cursorStyle: "line",
  bracketColors: true,
  guides: true,
  stickyScroll: true,
  scrollBeyond: true,
  minimap: true,
  wheelZoom: false,
  formatOnPaste: false,
  autoSave: false,
  autoSaveDelay: 1000,
  terminalFontSize: 13,
  terminalCursorBlink: true,
  animations: true,
  uiFont: "Segoe UI",
  uiFontSize: 13,
  accent: "#ffffff",
  editorColor: "#000000",
  sideColor: "#000000",
  barColor: "#000000",
  tabHeight: 33,
  showRail: true,
  showStatus: true,
  startupSound: true,
  restoreSession: true,
  showMemory: true,
  copilot: true,
};
export type Settings = typeof defaults;

function load(): Settings {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem("nocta.settings") ?? "{}") };
  } catch {
    return { ...defaults };
  }
}

export const settings = load();
const listeners: (() => void)[] = [];

export function onSettings(fn: () => void) {
  listeners.push(fn);
  fn();
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  settings[key] = value;
  try { localStorage.setItem("nocta.settings", JSON.stringify(settings)); } catch { /* setting lasts until exit */ }
  listeners.forEach((fn) => fn());
}

type Field =
  | { key: keyof Settings; label: string; range?: [number, number] }
  | { key: keyof Settings; label: string; options: [value: string, title: string][] };

const groups: [string, Field[]][] = [
  [t("Font"), [
    { key: "fontSize", label: t("Size"), range: [10, 28] },
    { key: "fontFamily", label: t("Family"), options: [["Cascadia Code", "Cascadia Code"], ["Cascadia Mono", "Cascadia Mono"], ["Consolas", "Consolas"], ["JetBrains Mono", "JetBrains Mono"], ["Fira Code", "Fira Code"], ["Courier New", "Courier New"]] },
    { key: "ligatures", label: t("Ligatures") },
    { key: "lineHeight", label: t("Line height (0 = auto)"), range: [0, 40] },
  ]],
  [t("Editor"), [
    { key: "tabSize", label: t("Indent width"), range: [1, 8] },
    { key: "insertSpaces", label: t("Indent with spaces") },
    { key: "wordWrap", label: t("Word wrap") },
    { key: "lineNumbers", label: t("Line numbers"), options: [["on", t("Normal")], ["relative", t("Relative")], ["off", t("Hidden")]] },
    { key: "whitespace", label: t("Spaces and tabs"), options: [["selection", t("In selection")], ["all", t("Always")], ["none", t("Hidden")]] },
    { key: "cursorStyle", label: t("Cursor"), options: [["line", t("Line")], ["block", t("Block")], ["underline", t("Underline")]] },
    { key: "bracketColors", label: t("Colored brackets") },
    { key: "guides", label: t("Indent guides") },
    { key: "stickyScroll", label: t("Sticky block headers") },
    { key: "scrollBeyond", label: t("Scroll past last line") },
    { key: "minimap", label: t("Minimap") },
    { key: "wheelZoom", label: t("Ctrl + wheel zooms font") },
    { key: "formatOnPaste", label: t("Format on paste") },
  ]],
  [t("Saving"), [
    { key: "autoSave", label: t("Auto save") },
    { key: "autoSaveDelay", label: t("Delay, ms"), range: [200, 10000] },
  ]],
  [t("Appearance"), [
    { key: "uiFont", label: t("Interface font"), options: [["Segoe UI", "Segoe UI"], ["Segoe UI Variable Text", "Segoe UI Variable"], ["Arial", "Arial"], ["Consolas", "Consolas"]] },
    { key: "uiFontSize", label: t("Font size"), range: [11, 18] },
    { key: "accent", label: t("Accent") },
    { key: "editorColor", label: t("Editor background") },
    { key: "sideColor", label: t("Side bar background") },
    { key: "barColor", label: t("Bar background") },
    { key: "tabHeight", label: t("Tab height"), range: [24, 48] },
    { key: "showRail", label: t("Activity bar") },
    { key: "showStatus", label: t("Status bar") },
  ]],
  [t("Terminal"), [
    { key: "terminalFontSize", label: t("Font size"), range: [9, 24] },
    { key: "terminalCursorBlink", label: t("Blinking cursor") },
  ]],
  [t("Interface and AI"), [
    { key: "animations", label: t("Animations") },
    { key: "startupSound", label: t("Startup sound") },
    { key: "restoreSession", label: t("Reopen previous tabs") },
    { key: "showMemory", label: t("Memory in status bar") },
    { key: "copilot", label: t("Copilot suggestions") },
  ]],
];

function control(field: Field) {
  const { key } = field;
  const value = settings[key];
  if ("options" in field) {
    const select = el("select");
    select.append(...field.options.map(([v, title]) => new Option(title, v)));
    select.value = String(value);
    select.onchange = () => setSetting(key, select.value as never);
    return select;
  }
  const input = el("input");
  if (typeof value === "boolean") {
    input.type = "checkbox";
    input.checked = value;
    input.onchange = () => setSetting(key, input.checked as never);
  } else if (typeof value === "string") {
    input.type = "color";
    input.value = value;
    input.oninput = () => setSetting(key, input.value as never);
  } else {
    const [min, max] = field.range ?? [0, 100];
    input.type = "number";
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.onchange = () => {
      const typed = input.value.trim() === "" ? NaN : Math.round(Number(input.value));
      const n = Math.min(max, Math.max(min, Number.isFinite(typed) ? typed : (defaults[key] as number)));
      input.value = String(n);
      setSetting(key, n as never);
    };
  }
  return input;
}

/** The window reloads to apply a language, so the person confirms that files are saved. */
export async function changeLanguage(id: string) {
  if (!(await confirmBox(t("Save your files first: the window will reload."), t("Done")))) return renderSettings();
  localStorage.setItem(LANGUAGE_KEY, id);
  location.reload();
}

function languageField() {
  const select = el("select");
  for (const [id, name] of [["en", "English"], ["ru", "Русский"], ["zh", "中文"], ["ja", "日本語"]])
    select.append(Object.assign(el("option", "", name), { value: id }));
  select.value = localStorage.getItem(LANGUAGE_KEY) ?? "en";
  select.onchange = () => changeLanguage(select.value);
  return el("label", "", "Language / Язык", select);
}

export function renderSettings() {
  const reset = el("button", "wide", t("Reset settings"));
  reset.onclick = () => {
    for (const key of Object.keys(defaults) as (keyof Settings)[]) setSetting(key, defaults[key] as never);
    renderSettings();
  };
  $("#settings").replaceChildren(
    languageField(),
    ...packSection(renderSettings),
    ...groups.flatMap(([title, fields]) => [
      el("div", "group", title),
      ...fields.map((field) => el("label", "", field.label, control(field))),
    ]),
    reset,
  );
}

onSettings(() => {
  document.documentElement.classList.toggle("calm", !settings.animations);
  document.documentElement.classList.toggle("no-mem", !settings.showMemory);
});
