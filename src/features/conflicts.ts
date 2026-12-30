//! Git merge conflicts: highlighted sides and choice buttons right above each conflict.
import { t } from "../i18n";
import * as monaco from "monaco-editor";
import { editor } from "../files";
import { say } from "../ui";
import { register } from "./registry";

type Conflict = { start: number; base?: number; middle: number; end: number };
type Side = "ours" | "theirs" | "both";

function find(model: monaco.editor.ITextModel) {
  const found: Conflict[] = [];
  let open: Partial<Conflict> | undefined;
  model.getLinesContent().forEach((text, i) => {
    const line = i + 1;
    if (text.startsWith("<<<<<<<")) open = { start: line };
    else if (open && text.startsWith("|||||||")) open.base = line;
    else if (open && text === "=======") open.middle = line;
    else if (open?.middle && text.startsWith(">>>>>>>")) {
      found.push({ ...open, end: line } as Conflict);
      open = undefined;
    }
  });
  return found;
}

/** Replaces conflicts from the end so line numbers above do not shift. One Ctrl+Z undoes all. */
function resolve(model: monaco.editor.ITextModel, list: Conflict[], side: Side) {
  const lines = model.getLinesContent();
  const edits = list.map((c) => {
    const ours = lines.slice(c.start, (c.base ?? c.middle) - 1);
    const theirs = lines.slice(c.middle, c.end - 1);
    const keep = side === "ours" ? ours : side === "theirs" ? theirs : [...ours, ...theirs];
    const last = c.end === model.getLineCount();
    const range = last
      ? new monaco.Range(c.start, 1, c.end, model.getLineMaxColumn(c.end))
      : new monaco.Range(c.start, 1, c.end + 1, 1);
    return { range, text: keep.join(model.getEOL()) + (!last && keep.length ? model.getEOL() : "") };
  });
  model.pushStackElement();
  model.pushEditOperations([], edits, () => null);
  model.pushStackElement();
}

const changed = new monaco.Emitter<monaco.languages.CodeLensProvider>();
const COMMAND = "nocta.conflict";

monaco.editor.registerCommand(COMMAND, (_services, uri: string, start: number, side: Side) => {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri));
  // the conflict is located again: text may have changed after the buttons were drawn
  const conflict = model && find(model).find((c) => c.start === start);
  if (model && conflict) resolve(model, [conflict], side);
  else say(t("The conflict has already changed"));
});

const provider: monaco.languages.CodeLensProvider = {
  onDidChange: changed.event,
  provideCodeLenses(model) {
    const lenses = find(model).flatMap((c) => ([["ours", t("Keep ours")], ["theirs", t("Take theirs")], ["both", t("Both")]] as const).map(([side, title]) => ({
      range: new monaco.Range(c.start, 1, c.start, 1),
      command: { id: COMMAND, title, arguments: [model.uri.toString(), c.start, side] },
    })));
    return { lenses, dispose() {} };
  },
};
monaco.languages.registerCodeLensProvider("*", provider);

monaco.editor.onDidCreateEditor((created) => queueMicrotask(() => {
  const view = created as monaco.editor.ICodeEditor;
  const marks = view.createDecorationsCollection();
  let timer = 0;
  const paint = () => {
    const model = view.getModel();
    const block = (from: number, to: number, className: string) => ({ range: new monaco.Range(from, 1, to, 1), options: { isWholeLine: true, className } });
    marks.set(model ? find(model).flatMap((c) => [block(c.start, (c.base ?? c.middle) - 1, "conflict-ours"), block(c.middle + 1, c.end, "conflict-theirs")]) : []);
  };
  view.onDidChangeModel(paint);
  view.onDidChangeModelContent(() => { clearTimeout(timer); timer = window.setTimeout(paint, 150); });
  view.onDidDispose(() => clearTimeout(timer));
  paint();
}));

function next() {
  const model = editor?.getModel();
  const list = model ? find(model) : [];
  if (!list.length) return say(t("No conflicts in this file"));
  const at = editor!.getPosition()?.lineNumber ?? 0;
  const target = list.find((c) => c.start > at) ?? list[0];
  editor!.setPosition({ lineNumber: target.start, column: 1 });
  editor!.revealLineInCenter(target.start);
  editor!.focus();
  say(t("Conflicts: {count}", { count: list.length }));
}

const all = (side: Side) => () => {
  const model = editor?.getModel();
  const list = model ? find(model) : [];
  if (!list.length) return say(t("No conflicts in this file"));
  resolve(model!, list.reverse(), side);
  say(t("Resolved: {count}", { count: list.length }));
};

register({ icon: "goto", title: t("Next merge conflict"), key: "Ctrl+Alt+N", run: next });
register({ icon: "goto", title: t("Conflicts: accept all ours"), run: all("ours") });
register({ icon: "goto", title: t("Conflicts: accept all theirs"), run: all("theirs") });
