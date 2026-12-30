//! Line bookmarks that survive restarts.
import { t } from "../i18n";
import { active, editor, openFile } from "../files";
import { picker } from "../palette";
import { baseName, say } from "../ui";
import { register } from "./registry";

type Mark = { path: string; line: number; text: string };
const KEY = "nocta.bookmarks";
let marks: Mark[] = [];
try { marks = JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { /* start with an empty list */ }

function toggle() {
  const line = editor?.getPosition()?.lineNumber;
  const model = editor?.getModel();
  if (!line || !model || !active) return say(t("Open a file and put the cursor on a line"));
  const at = marks.findIndex((m) => m.path === active && m.line === line);
  if (at >= 0) marks.splice(at, 1);
  else marks.push({ path: active, line, text: model.getLineContent(line).trim().slice(0, 120) });
  localStorage.setItem(KEY, JSON.stringify(marks));
  say(at >= 0 ? t("Bookmark removed") : t("Bookmark added"));
}

function list() {
  if (!marks.length) return say(t("No bookmarks: Ctrl+Alt+K adds one on the current line"));
  picker(t("Bookmarks"), (q) => marks.filter((m) => `${m.path} ${m.text}`.toLowerCase().includes(q))
    .map((m) => ({ icon: "file", title: m.text || t("(empty line)"), note: `${baseName(m.path)}:${m.line}`, run: () => openFile(m.path, { line: m.line, column: 1, length: 0 }) })));
}

register({ icon: "file", title: t("Toggle bookmark"), key: "Ctrl+Alt+K", run: toggle });
register({ icon: "file", title: t("Bookmark list"), key: "Ctrl+Alt+L", run: list });
