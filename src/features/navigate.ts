//! Back and forward navigation, closed tabs and recent files.
import { t } from "../i18n";
import * as monaco from "monaco-editor";
import { addDocHook, openFile } from "../files";
import { picker } from "../palette";
import { baseName, parentDir, say } from "../ui";
import { register } from "./registry";

type Place = { path: string; line: number; column: number };
const back: Place[] = [];
const forward: Place[] = [];
const closed: string[] = [];
let recent: string[] = [];
try { recent = JSON.parse(localStorage.getItem("nocta.recentFiles") ?? "[]"); } catch { /* the list starts over */ }
let here: Place | undefined;
let jumping = false;

function moved(next: Place) {
  // small cursor moves are not history: only noticeable jumps are recorded
  if (!jumping && here && (here.path !== next.path || Math.abs(here.line - next.line) > 10)) {
    back.push(here);
    if (back.length > 100) back.shift();
    forward.length = 0;
  }
  here = next;
}

async function go(from: Place[], to: Place[]) {
  const target = from.pop();
  if (!target) return say(t("Nowhere else to go"));
  if (here) to.push(here);
  jumping = true;
  try {
    await openFile(target.path, { line: target.line, column: target.column, length: 0 });
    here = target;
  } finally { jumping = false; }
}

addDocHook({
  focus: (model) => {
    const path = model.uri.fsPath;
    recent = [path, ...recent.filter((p) => p !== path)].slice(0, 40);
    localStorage.setItem("nocta.recentFiles", JSON.stringify(recent));
  },
  close: (model) => { closed.push(model.uri.fsPath); },
});

monaco.editor.onDidCreateEditor((created) => queueMicrotask(() => {
  const view = created as monaco.editor.ICodeEditor;
  const track = () => {
    const model = view.getModel();
    const at = view.getPosition();
    if (model?.uri.scheme === "file" && at) moved({ path: model.uri.fsPath, line: at.lineNumber, column: at.column });
  };
  view.onDidChangeCursorPosition(track);
  view.onDidChangeModel(track);
}));

const list = (title: string, paths: string[]) => picker(title, (q) => paths.filter((p) => p.toLowerCase().includes(q))
  .map((p) => ({ icon: "file", title: baseName(p), note: parentDir(p), run: () => openFile(p) })));

register({ icon: "undo", title: t("Go back"), key: "Alt+ArrowLeft", run: () => go(back, forward) });
register({ icon: "redo", title: t("Go forward"), key: "Alt+ArrowRight", run: () => go(forward, back) });
register({ icon: "file", title: t("Reopen closed tab"), key: "Ctrl+Shift+T", run: () => { const p = closed.pop(); return p ? openFile(p) : say(t("No closed tabs")); } });
register({ icon: "file", title: t("Recent files"), key: "Ctrl+Alt+R", run: () => list(t("Recent files"), recent) });
