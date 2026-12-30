import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import TsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import CssWorker from "monaco-editor/esm/vs/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/esm/vs/language/html/html.worker?worker";
import { mediaKind, showMedia } from "./viewer";
import { $, arrange, askText, baseName, confirmBox, el, icon, iconButton, joinPath, parentDir, row, say, showMenu } from "./ui";
import { onSettings, settings } from "./settings";

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === "typescript" || label === "javascript") return new TsWorker();
    if (label === "json") return new JsonWorker();
    if (["css", "scss", "less"].includes(label)) return new CssWorker();
    if (["html", "handlebars", "razor"].includes(label)) return new HtmlWorker();
    return new EditorWorker();
  },
};

monaco.editor.defineTheme("nocta", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: { "editor.background": "#000000", "editorGutter.background": "#000000", "minimap.background": "#000000" },
});

monaco.editor.setTheme("nocta");

type Entry = [dir: boolean, name: string, path: string];
type Doc = { model: monaco.editor.ITextModel; saved: number; view?: monaco.editor.ICodeEditorViewState | null; timer?: number; backup?: number; queue?: Promise<unknown>; disk?: number; written?: string; asking?: boolean };

const docs = new Map<string, Doc>();
/** All tabs in order: texts and media files. */
const opened: string[] = [];

/** Subscribers to document lifecycle: language servers and Copilot. */
export type DocHook = {
  open?(model: monaco.editor.ITextModel): void;
  change?(model: monaco.editor.ITextModel, e: monaco.editor.IModelContentChangedEvent): void;
  close?(model: monaco.editor.ITextModel): void;
  focus?(model: monaco.editor.ITextModel): void;
  save?(model: monaco.editor.ITextModel): void;
};
const hooks: DocHook[] = [];
export function addDocHook(hook: DocHook) {
  hooks.push(hook);
  for (const d of docs.values()) hook.open?.(d.model);
}
export const models = () => [...docs.values()].map((d) => d.model);
const expanded = new Set<string>();
export let active = "";
export let folder = "";
export let editor: monaco.editor.IStandaloneCodeEditor | undefined;

const emit = (name: "nocta:folder" | "nocta:changed") => dispatchEvent(new Event(name));
const dirty = (d: Doc) => d.model.getAlternativeVersionId() !== d.saved;
export const hasUnsaved = () => [...docs.values()].some(dirty);

const editorOptions = () => ({
  fontSize: settings.fontSize,
  fontFamily: `"${settings.fontFamily}", Consolas, monospace`,
  fontLigatures: settings.ligatures,
  lineHeight: settings.lineHeight,
  wordWrap: settings.wordWrap ? "on" as const : "off" as const,
  lineNumbers: settings.lineNumbers as "on" | "off" | "relative",
  renderWhitespace: settings.whitespace as "selection" | "all" | "none",
  cursorStyle: settings.cursorStyle as "line" | "block" | "underline",
  "bracketPairColorization.enabled": settings.bracketColors,
  guides: { indentation: settings.guides },
  stickyScroll: { enabled: settings.stickyScroll },
  scrollBeyondLastLine: settings.scrollBeyond,
  minimap: { enabled: settings.minimap },
  mouseWheelZoom: settings.wheelZoom,
  formatOnPaste: settings.formatOnPaste,
  smoothScrolling: settings.animations,
  cursorSmoothCaretAnimation: settings.animations ? "on" as const : "off" as const,
});
const modelOptions = () => ({ tabSize: settings.tabSize, insertSpaces: settings.insertSpaces });

onSettings(() => {
  editor?.updateOptions(editorOptions());
  for (const d of docs.values()) d.model.updateOptions(modelOptions());
});

// backup writes and deletes run strictly in turn, or an old copy returns after saving
function backup(path: string, d: Doc) {
  clearTimeout(d.backup);
  d.backup = undefined;
  return (d.queue = (d.queue ?? Promise.resolve())
    .then(() => (dirty(d) && !d.model.isDisposed()
      ? invoke("recovery_put", { path, text: d.model.getValue() })
      : invoke("recovery_drop", { path })))
    .catch((e) => console.error(e)));
}

function forget(path: string, d: Doc) {
  clearTimeout(d.backup);
  return (d.queue = (d.queue ?? Promise.resolve())
    .then(() => invoke("recovery_drop", { path }))
    .catch((e) => console.error(e)));
}

/** The user chose to quit without saving. */
export const forgetAll = () => Promise.all([...docs].map(([path, d]) => forget(path, d)));

/** The watchdog asks to save: backups first, then the files. */
export async function emergencySave() {
  await Promise.all([...docs].filter(([, d]) => dirty(d)).map(([path, d]) => backup(path, d)));
  await saveAll();
  return !hasUnsaved();
}

export async function restoreRecovery() {
  const copies = await invoke<{ path: string; text: string }[]>("recovery_list").catch(() => []);
  if (!copies.length) return;
  const names = copies.slice(0, 5).map((c) => baseName(c.path)).join(", ");
  // cancelling keeps backups: a click outside the window must not cost any work
  if (!(await confirmBox(t("Restore unsaved files ({0}): {1}? If you cancel, I will ask again next time.", { 0: copies.length, 1: names }), t("Restore")))) return;
  for (const { path, text } of copies) {
    // the original file may be gone: create an empty one and fill it from the backup
    await invoke("create_entry", { path, dir: false }).catch(() => {});
    await openFile(path);
    const model = docs.get(path)?.model;
    if (!model) continue;
    if (model.getValue() === text) await invoke("recovery_drop", { path });
    else model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
  }
}

function status() {
  const model = docs.get(active)?.model;
  const pos = editor?.getPosition();
  $("#st-pos").textContent = model && pos ? t("Ln {0}, Col {1}", { 0: pos.lineNumber, 1: pos.column }) : "";
  $("#st-lang").textContent = model ? model.getLanguageId() : "";
  $("#st-eol").textContent = model ? (model.getEOL() === "\n" ? "LF" : "CRLF") : "";
  $("#st-enc").textContent = model ? "UTF-8" : "";
}

const tabNodes = new Map<string, HTMLElement>();
const pinned = new Set<string>();
let dragged = "";

function move(path: string, to: number) {
  const from = opened.indexOf(path);
  if (from < 0 || to < 0) return;
  opened.splice(to, 0, ...opened.splice(from, 1));
  tabs();
  remember();
}

function togglePin(path: string) {
  if (!pinned.delete(path)) {
    move(path, pinned.size);
    pinned.add(path);
  } else move(path, pinned.size);
  tabs();
}

async function closeList(paths: string[]) {
  for (const path of paths) if (!pinned.has(path)) await closeDoc(path);
}

function tabs() {
  arrange($("#tabs"), opened.map((path) => {
    let tab = tabNodes.get(path);
    if (!tab) {
      const name = el("button", "");
      name.title = path;
      name.onclick = () => show(path);
      tab = el("div", "tab", name, iconButton("close", t("Close"), () => closeDoc(path)));
      tab.onauxclick = (e) => { if (e.button === 1) closeDoc(path); };
      tab.oncontextmenu = (e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          ["split", t("Open to the right"), () => split(path)],
          ["save", pinned.has(path) ? t("Unpin") : t("Pin"), () => togglePin(path)],
          ["close", t("Close"), () => closeDoc(path)],
          ["close", t("Close others"), () => closeList(opened.filter((p) => p !== path))],
          ["close", t("Close to the right"), () => closeList(opened.slice(opened.indexOf(path) + 1))],
          ["close", t("Close saved"), () => closeList(opened.filter((p) => !docs.has(p) || !dirty(docs.get(p)!)))],
          ["copy", t("Copy path"), () => copyText(path)],
        ]);
      };
      tab.draggable = true;
      tab.ondragstart = (e) => { dragged = path; e.dataTransfer?.setData("text/plain", path); };
      tab.ondragover = (e) => { if (dragged) e.preventDefault(); };
      tab.ondrop = (e) => { e.preventDefault(); move(dragged, opened.indexOf(path)); };
      tab.ondragend = () => { dragged = ""; };
      tabNodes.set(path, tab);
    }
    const d = docs.get(path);
    const text = `${d && dirty(d) ? "• " : ""}${baseName(path)}`;
    if (tab.firstChild!.textContent !== text) tab.firstChild!.textContent = text;
    tab.classList.toggle("on", path === active);
    tab.classList.toggle("pinned", pinned.has(path));
    return tab;
  }));
  for (const path of tabNodes.keys()) if (!opened.includes(path)) tabNodes.delete(path);
}

let restoring = false;
function remember() {
  if (restoring) return;
  try { localStorage.setItem("nocta.session", JSON.stringify({ folder, opened, active })); } catch { /* no session */ }
}

/** Previous folder and tabs. Missing files are skipped silently. */
export async function restoreSession() {
  if (!settings.restoreSession || folder || opened.length) return;
  let last: { folder?: string; opened?: string[]; active?: string } = {};
  try { last = JSON.parse(localStorage.getItem("nocta.session") ?? "{}"); } catch { return; }
  restoring = true;
  try {
    if (last.folder && (await invoke("list_dir", { path: last.folder }).then(() => true, () => false))) await setFolder(last.folder);
    for (const path of last.opened ?? []) await openFile(path);
    if (last.active && opened.includes(last.active)) show(last.active);
  } finally {
    restoring = false;
    remember();
  }
}

export function show(path: string) {
  const prev = docs.get(active);
  if (prev && editor) prev.view = editor.saveViewState();
  active = path;
  const d = docs.get(path);
  const media = !d && opened.includes(path);
  $("#empty").hidden = !!d || media;
  $("#editor").hidden = !d;
  showMedia(media ? path : "");
  if (d) {
    if (!editor) {
      editor = monaco.editor.create($("#editor"), { automaticLayout: true, fixedOverflowWidgets: true, ...editorOptions() });
      editor.onDidChangeCursorPosition(status);
    }
    editor.setModel(d.model);
    if (d.view) editor.restoreViewState(d.view);
    editor.focus();
    hooks.forEach((h) => h.focus?.(d.model));
  }
  tabs();
  status();
  markActive();
  remember();
}

function drop(path: string) {
  const index = opened.indexOf(path);
  if (index < 0) return;
  opened.splice(index, 1);
  pinned.delete(path);
  const d = docs.get(path);
  if (d) {
    clearTimeout(d.timer);
    forget(path, d);
    docs.delete(path);
  }
  if (path === active) show(opened[opened.length - 1] ?? "");
  if (d) {
    hooks.forEach((h) => h.close?.(d.model));
    d.model.dispose();
  }
  tabs();
  remember();
}

export async function closeDoc(path = active) {
  const d = docs.get(path);
  if (d && dirty(d) && !(await confirmBox(t("{0} is not saved. Close without saving?", { 0: baseName(path) }), t("Close")))) return;
  drop(path);
}

export async function openFile(path: string, at?: { line: number; column: number; length: number }) {
  try {
    if (mediaKind(path)) {
      if (!opened.includes(path)) opened.push(path);
      show(path);
      return say(path);
    }
    if (!docs.has(path)) {
      say(t("Opening {0}…", { 0: baseName(path) }));
      const bytes = await invoke<ArrayBuffer>("read_file", { path });
      // non-UTF-8 raises an error instead of producing corrupted text
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      if (!docs.has(path)) {
        const model = monaco.editor.createModel(text, undefined, monaco.Uri.file(path));
        model.updateOptions(modelOptions());
        const doc: Doc = { model, saved: model.getAlternativeVersionId(), written: text };
        docs.set(path, doc);
        opened.push(path);
        hooks.forEach((h) => h.open?.(model));
        model.onDidChangeContent((e) => {
          hooks.forEach((h) => h.change?.(model, e));
          tabs();
          clearTimeout(doc.timer);
          // large files are backed up less often so typing does not lag
          clearTimeout(doc.backup);
          doc.backup = window.setTimeout(() => backup(path, doc), model.getValueLength() > 2_000_000 ? 3000 : 400);
          if (settings.autoSave) doc.timer = window.setTimeout(() => save(path), settings.autoSaveDelay);
        });
      }
    }
    show(path);
    say(path);
    if (at && editor) {
      const range = new monaco.Range(at.line, at.column, at.line, at.column + at.length);
      editor.setSelection(range);
      editor.revealRangeInCenter(range);
    }
  } catch (e) {
    say(t("Could not open: {0}", { 0: e }));
  }
}

/** false: a question to the user is open, saving is not allowed yet. */
async function checkDisk(path: string, d: Doc) {
  if (d.asking) return false;
  const [time] = await invoke<(number | null)[]>("mtimes", { paths: [path] });
  if (time === null || time === d.disk) return true;
  d.asking = true;
  try {
    const bytes = await invoke<ArrayBuffer>("read_file", { path });
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    d.disk = time;
    // our own write, or the content did not change
    if (text === d.written || d.model.isDisposed()) return true;
    d.written = text;
    if (!dirty(d) || (await confirmBox(t("{0} was changed by another program. Load the version from disk? Cancel keeps yours.", { 0: baseName(path) }), t("Load")))) {
      reloadFile(path, text);
    }
  } catch (e) {
    console.error(e); // the file is still being written: check next time
  } finally {
    d.asking = false;
  }
  return true;
}

async function watchDisk() {
  for (const [path, d] of docs) await checkDisk(path, d).catch(console.error);
  setTimeout(watchDisk, 1500);
}

export async function save(path = active) {
  const d = docs.get(path);
  if (!d || !(await checkDisk(path, d).catch(() => true))) return;
  const version = d.model.getAlternativeVersionId();
  try {
    const text = d.model.getValue(undefined, true);
    d.written = text;
    await invoke("write_file", { path, text });
    d.saved = version;
    backup(path, d);
    hooks.forEach((h) => h.save?.(d.model));
    tabs();
    say(t("Saved"));
    emit("nocta:changed");
  } catch (e) {
    say(t("Could not save: {0}", { 0: e }));
  }
}

export async function saveAll() {
  for (const [path, d] of docs) if (dirty(d)) await save(path);
}

export function editorAction(id: string) {
  if (!editor || !docs.has(active)) return;
  editor.focus();
  editor.trigger("nocta", id, null);
}

function markActive() {
  for (const b of $("#tree").querySelectorAll<HTMLElement>(".row")) b.classList.toggle("on", b.dataset.path === active);
}

// a folder is read only when expanded, long lists arrive in chunks
async function fill(list: HTMLElement, path: string) {
  let entries: Entry[];
  try {
    entries = await invoke<Entry[]>("list_dir", { path });
  } catch (e) {
    return say(t("The folder cannot be read: {0}", { 0: e }));
  }
  let from = 0;
  const more = () => {
    for (const [dir, name, full] of entries.slice(from, (from += 500))) {
      const li = el("li");
      let sub: HTMLElement | undefined;
      const glyph = () => (dir ? (expanded.has(full) ? "folder-open" : "folder") : "file");
      const expand = () => {
        sub = el("ul");
        li.append(sub);
        fill(sub, full);
      };
      const b = row(glyph(), name, () => {
        if (!dir) return void openFile(full);
        if (expanded.delete(full)) {
          sub?.remove();
          sub = undefined;
        } else {
          expanded.add(full);
          expand();
        }
        b.firstElementChild!.replaceWith(icon(glyph()));
      });
      b.dataset.path = full;
      if (full === active) b.classList.add("on");
      b.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        entryMenu(e.clientX, e.clientY, full, dir);
      };
      li.append(b);
      list.append(li);
      if (dir && expanded.has(full)) expand();
    }
    if (from < entries.length) {
      const li = el("li");
      li.append(row("chevron-down", t("Show more"), () => { li.remove(); more(); }));
      list.append(li);
    }
  };
  more();
}

export async function refreshTree() {
  if (!folder) return;
  const list = el("ul");
  $("#tree").replaceChildren(list);
  await fill(list, folder);
  emit("nocta:changed");
}

export function collapseAll() {
  expanded.clear();
  refreshTree();
}

async function setFolder(path: string) {
  folder = path;
  expanded.clear();
  $("#open").hidden = true;
  emit("nocta:folder");
  await refreshTree();
  remember();
}

export async function openFolder() {
  const path = await open({ directory: true });
  if (path) await setFolder(path);
}

async function askName(title: string, value = "") {
  const name = (await askText(title, value))?.trim();
  if (!name) return null;
  if (/[\\/]/.test(name) || name === "." || name === "..") {
    say(t("The name must not contain \\ or /"));
    return null;
  }
  return name;
}

export async function createEntry(dir: boolean, parent = folder) {
  if (!parent) return say(t("Open a folder first"));
  const name = await askName(dir ? t("New folder name") : t("New file name"));
  if (!name) return;
  const path = joinPath(parent, name);
  try {
    await invoke("create_entry", { path, dir });
    if (parent !== folder) expanded.add(parent);
    await refreshTree();
    if (!dir) await openFile(path);
  } catch (e) {
    say(t("Could not create: {0}", { 0: e }));
  }
}

const inside = (path: string, root: string) =>
  path === root || path.startsWith(root + "/") || path.startsWith(root + "\\");

async function renameEntry(path: string) {
  const name = await askName(t("New name"), baseName(path));
  if (!name || name === baseName(path)) return;
  const affected = opened.filter((p) => inside(p, path));
  if (affected.some((p) => docs.has(p) && dirty(docs.get(p)!))) return say(t("Save the open files under this path first"));
  const to = joinPath(parentDir(path), name);
  try {
    await invoke("rename_entry", { from: path, to });
    affected.forEach(drop);
    if (expanded.delete(path)) expanded.add(to);
    await refreshTree();
    for (const p of affected) await openFile(to + p.slice(path.length));
  } catch (e) {
    say(t("Could not rename: {0}", { 0: e }));
  }
}

async function deleteEntry(path: string) {
  if (!(await confirmBox(t("Move “{0}” to the Recycle Bin?", { 0: baseName(path) }), t("Move to Recycle Bin")))) return;
  try {
    await invoke("delete_entry", { path });
    opened.filter((p) => inside(p, path)).forEach(drop);
    await refreshTree();
  } catch (e) {
    say(t("Could not delete: {0}", { 0: e }));
  }
}

const copyText = (text: string) =>
  navigator.clipboard.writeText(text).then(() => say(t("Path copied")), (e) => say(`${e}`));

function treeKeys(e: KeyboardEvent) {
  const current = (e.target as HTMLElement).closest<HTMLElement>(".row");
  if (!current) return;
  const rows = [...$("#tree").querySelectorAll<HTMLElement>(".row")].filter((r) => r.offsetParent);
  const at = rows.indexOf(current);
  const path = current.dataset.path;
  const isDir = !!path && !current.querySelector('img[src*="file"]');
  if (e.key === "ArrowDown") rows[at + 1]?.focus();
  else if (e.key === "ArrowUp") rows[at - 1]?.focus();
  else if (e.key === "ArrowRight" && isDir && !expanded.has(path)) current.click();
  else if (e.key === "ArrowLeft" && isDir && expanded.has(path)) current.click();
  else if (e.key === "F2" && path) renameEntry(path);
  else if (e.key === "Delete" && path) deleteEntry(path);
  else return;
  e.preventDefault();
}

// filters the expanded part of the tree without reading the disk again
function filterTree(query: string) {
  const items = [...$("#tree").querySelectorAll<HTMLElement>("li")].reverse();
  for (const li of items) {
    const own = li.querySelector(":scope > .row span")?.textContent?.toLowerCase().includes(query);
    li.hidden = !!query && !own && !li.querySelector("li:not([hidden])");
  }
}

function entryMenu(x: number, y: number, path: string, dir: boolean) {
  const parent = dir ? path : parentDir(path);
  showMenu(x, y, [
    ["file-plus", t("New file"), () => createEntry(false, parent)],
    ["folder-plus", t("New folder"), () => createEntry(true, parent)],
    ["rename", t("Rename"), () => renameEntry(path)],
    ["copy", t("Copy path"), () => navigator.clipboard.writeText(path).then(() => say(t("Path copied")), (e) => say(`${e}`))],
    ["copy", t("Copy relative path"), () => copyText(path.slice(folder.length + 1))],
    ["trash", t("Move to Recycle Bin"), () => deleteEntry(path)],
  ]);
}

export function initFiles() {
  watchDisk();
  const find = Object.assign(el("input"), { ariaLabel: t("Filter expanded files"), spellcheck: false, className: "tree-filter" });
  find.oninput = () => filterTree(find.value.trim().toLowerCase());
  $("#tree").before(find);
  $("#tree").onkeydown = treeKeys;
  $("#open").onclick = openFolder;
  $("#tree").oncontextmenu = (e) => {
    if (!folder) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      ["file-plus", t("New file"), () => createEntry(false)],
      ["folder-plus", t("New folder"), () => createEntry(true)],
      ["refresh", t("Refresh"), refreshTree],
    ]);
  };
  $("#tree-tools").append(
    iconButton("file-plus", t("New file"), () => createEntry(false)),
    iconButton("folder-plus", t("New folder"), () => createEntry(true)),
    iconButton("refresh", t("Refresh"), refreshTree),
    iconButton("collapse", t("Collapse all"), collapseAll),
  );
}

/** The IDE changed the file itself (project replace): the open tab gets the new text. */
export function reloadFile(path: string, text: string) {
  const d = docs.get(path);
  if (!d) return;
  const plain = text.replace(/^\uFEFF/, "");
  d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text: plain }], () => null);
  clearTimeout(d.timer);
  d.saved = d.model.getAlternativeVersionId();
  d.written = text;
  backup(path, d);
  tabs();
}

let side: monaco.editor.IStandaloneCodeEditor | undefined;
let sideModel: monaco.IDisposable | undefined;
let sideSettings = false;
function closeSplit() {
  sideModel?.dispose();
  sideModel = undefined;
  side?.dispose();
  side = undefined;
  $("#editor2").hidden = true;
}

/** No path: open or close the right pane with the current file. */
export function split(path?: string) {
  if (!path && side) return closeSplit();
  const model = docs.get(path ?? active)?.model;
  if (!model) return say(t("Open a text file"));
  $("#editor2").hidden = false;
  if (!side) {
    side = monaco.editor.create($("#editor2"), { automaticLayout: true, fixedOverflowWidgets: true, ...editorOptions() });
    // a single subscription for good, not a new one on every split
    if (!sideSettings) {
      sideSettings = true;
      onSettings(() => side?.updateOptions(editorOptions()));
    }
  }
  side.setModel(model);
  sideModel?.dispose();
  sideModel = model.onWillDispose(() => { if (side?.getModel() === model) closeSplit(); });
}
