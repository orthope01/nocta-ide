//! Local history: file versions on open and save, compare and restore without Git.
import { t, locale } from "../i18n";
import * as monaco from "monaco-editor";
import { active, addDocHook, models } from "../files";
import { picker } from "../palette";
import { baseName, el, overlay, say } from "../ui";
import { register, report } from "./registry";

type Version = { id?: number; path: string; time: number; text: string };
const LIMIT = 30;
const MAX_TEXT = 1_000_000;

const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

let opening: Promise<IDBDatabase> | undefined;
function database() {
  if (!opening) {
    const request = indexedDB.open("nocta-history", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("v", { keyPath: "id", autoIncrement: true }).createIndex("path", "path");
    opening = done(request);
  }
  return opening;
}

const store = async (mode: IDBTransactionMode) => (await database()).transaction("v", mode).objectStore("v");
const versions = async (path: string) => done<Version[]>((await store("readonly")).index("path").getAll(path));

async function snapshot(model: monaco.editor.ITextModel) {
  if (model.getValueLength() > MAX_TEXT) return;
  const path = model.uri.fsPath;
  const text = model.getValue();
  const old = await versions(path);
  if (old[old.length - 1]?.text === text) return;
  const writer = await store("readwrite");
  await done(writer.add({ path, time: Date.now(), text }));
  for (const extra of old.slice(0, Math.max(0, old.length + 1 - LIMIT))) writer.delete(extra.id!);
}

function compare(model: monaco.editor.ITextModel, version: Version) {
  const before = monaco.editor.createModel(version.text, model.getLanguageId());
  let diff: monaco.editor.IStandaloneDiffEditor | undefined;
  const { box, close } = overlay(() => { diff?.dispose(); before.dispose(); });
  box.style.width = "90vw";
  const host = el("div");
  host.style.height = "68vh";
  const restore = el("button", "wide", t("Restore this version"));
  restore.onclick = () => {
    if (model.isDisposed()) return close();
    // the edit goes through editor history: Ctrl+Z reverts everything
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: version.text }], () => null);
    model.pushStackElement();
    close();
  };
  box.append(el("h3", "", t("{name}: {time} and now", { name: baseName(version.path), time: new Date(version.time).toLocaleString(locale) })), host, restore);
  diff = monaco.editor.createDiffEditor(host, { automaticLayout: true, readOnly: true });
  diff.setModel({ original: before, modified: model });
}

async function show() {
  const model = models().find((m) => m.uri.fsPath.toLowerCase() === active.toLowerCase());
  if (!model) return say(t("Open a text file"));
  const list = (await versions(model.uri.fsPath)).reverse();
  if (!list.length) return say(t("No versions yet"));
  picker(t("Local history"), (q) => list.map((v) => ({ v, title: new Date(v.time).toLocaleString(locale) }))
    .filter((x) => x.title.includes(q))
    .map(({ v, title }) => ({ icon: "file", title, note: t("{count} chars", { count: v.text.length }), run: () => compare(model, v) })));
}

const keep = (model: monaco.editor.ITextModel) => { snapshot(model).catch(report(t("Local history"))); };
addDocHook({ open: keep, save: keep });
register({ icon: "file", title: t("Local file history"), key: "Ctrl+Alt+H", run: show });
