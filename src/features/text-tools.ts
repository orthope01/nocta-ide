//! Transforms of the selection (or whole file) and a distraction-free mode.
import { t } from "../i18n";
import * as monaco from "monaco-editor";
import { editor } from "../files";
import { picker } from "../palette";
import { $, say } from "../ui";
import { register } from "./registry";

const lines = (f: (l: string[]) => string[]) => (t: string) => f(t.split("\n")).join("\n");
const words = (t: string) => t.replace(/([a-zа-яё0-9])([A-ZА-ЯЁ])/g, "$1 $2").split(/[\s_-]+/).filter(Boolean).map((w) => w.toLowerCase());
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const perLine = (f: (w: string[]) => string) => lines((l) => l.map((line) => line.trim() ? line.match(/^\s*/)![0] + f(words(line)) : line));
const bytes = (t: string) => String.fromCharCode(...new TextEncoder().encode(t));

const TOOLS: [string, (t: string) => string][] = [
  [t("Sort lines"), lines((l) => [...l].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })))],
  [t("Reverse line order"), lines((l) => [...l].reverse())],
  [t("Remove duplicate lines"), lines((l) => [...new Set(l)])],
  [t("Remove empty lines"), lines((l) => l.filter((x) => x.trim()))],
  [t("Trim trailing spaces"), lines((l) => l.map((x) => x.replace(/[ \t]+$/, "")))],
  [t("UPPER CASE"), (t) => t.toUpperCase()], [t("lower case"), (t) => t.toLowerCase()],
  ["camelCase", perLine((w) => w.map((x, i) => (i ? cap(x) : x)).join(""))],
  ["PascalCase", perLine((w) => w.map(cap).join(""))],
  ["snake_case", perLine((w) => w.join("_"))], ["kebab-case", perLine((w) => w.join("-"))],
  [t("JSON: format"), (t) => JSON.stringify(JSON.parse(t), null, 2)],
  [t("JSON: minify"), (t) => JSON.stringify(JSON.parse(t))],
  [t("Base64: encode"), (t) => btoa(bytes(t))],
  [t("Base64: decode"), (t) => new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(t.trim()), (c) => c.charCodeAt(0)))],
  [t("URL: encode"), encodeURIComponent], [t("URL: decode"), decodeURIComponent],
];

function apply(title: string, transform: (t: string) => string) {
  const model = editor?.getModel();
  const selection = editor?.getSelection();
  if (!model || !selection) return say(t("Open a text file"));
  const range = selection.isEmpty() ? model.getFullModelRange() : monaco.Range.lift(selection);
  try {
    const text = transform(model.getValueInRange(range, monaco.editor.EndOfLinePreference.LF));
    editor!.pushUndoStop();
    editor!.executeEdits("nocta.text", [{ range, text }]);
    editor!.pushUndoStop();
  } catch (e) { say(`${title}: ${e instanceof Error ? e.message : e}`); }
}

register({ icon: "format", title: t("Text tools"), key: "Ctrl+Alt+X", run: () => picker(t("Transform"), (q) =>
  TOOLS.filter(([t]) => t.toLowerCase().includes(q)).map(([title, f]) => ({ icon: "format", title, note: "", run: () => apply(title, f) }))) });
register({ icon: "sidebar", title: t("Zen mode"), key: "Ctrl+Alt+Z", run: () => {
  $("#app").classList.toggle("zen");
  dispatchEvent(new Event("resize"));
} });
