import { t } from "./i18n";
//! Project search and replace: path filter, collapsible files, query history.
import { invoke } from "@tauri-apps/api/core";
import { folder, models, openFile, reloadFile } from "./files";
import { $, el, joinPath, row, say } from "./ui";

type Hit = { path: string; line: number; column: number; length: number; before: string; matched: string; after: string };
const LIMIT = 1000;
let timer = 0;
let request = 0;
let hits: Hit[] = [];
let shown = { query: "", caseSensitive: false };
const collapsed = new Set<string>();
const history: string[] = [];

const field = (ariaLabel: string) => Object.assign(el("input"), { ariaLabel, spellcheck: false });
const where = field(t("Only paths containing…"));
const replacement = field(t("Replace with"));
const replaceButton = el("button", "wide", t("Replace all"));
let armed = false;

const visible = () => {
  const part = where.value.trim().toLowerCase().replaceAll("\\", "/");
  return hits.filter((h) => h.path.toLowerCase().replaceAll("\\", "/").includes(part));
};

function disarm() {
  armed = false;
  replaceButton.textContent = t("Replace all");
}

function draw() {
  disarm();
  const list = visible();
  const files = new Map<string, Hit[]>();
  for (const h of list) files.set(h.path, [...(files.get(h.path) ?? []), h]);
  replaceButton.disabled = !list.length || hits.length >= LIMIT;
  $("#q-info").textContent = hits.length >= LIMIT
    ? t("Showing the first {0}. Narrow the query to replace", { 0: LIMIT })
    : t("Matches: {0}, files: {1}", { 0: list.length, 1: files.size });
  $("#results").replaceChildren(...[...files].flatMap(([path, found]) => {
    const head = el("button", "group", `${collapsed.has(path) ? "▸" : "▾"} ${path} (${found.length})`);
    head.onclick = () => { if (!collapsed.delete(path)) collapsed.add(path); draw(); };
    if (collapsed.has(path)) return [head];
    return [head, ...found.map((h) => {
      const line = row("goto", "", () => openFile(joinPath(folder, h.path), h));
      line.lastElementChild!.append(h.before, el("mark", "", h.matched), h.after);
      line.title = `${h.path}:${h.line}`;
      return line;
    })];
  }));
}

async function search() {
  const query = $<HTMLInputElement>("#q").value;
  const caseSensitive = $("#q-case").ariaPressed === "true";
  const id = ++request;
  const info = $("#q-info");
  hits = [];
  disarm();
  replaceButton.disabled = true;
  $("#results").replaceChildren();
  if (!folder) return void (info.textContent = t("Open a folder first"));
  if (query.length < 2) return void (info.textContent = query ? t("Type at least 2 characters") : "");
  info.textContent = t("Searching…");
  try {
    const found = await invoke<Hit[]>("search_text", { root: folder, query, caseSensitive });
    if (id !== request) return;
    hits = found;
    shown = { query, caseSensitive };
    draw();
  } catch (e) {
    if (id === request) info.textContent = t("Search failed: {0}", { 0: e });
  }
}

/** Open files change in the editor (undoable), the rest are written to disk. */
async function replaceAll() {
  const paths = [...new Set(visible().map((h) => h.path))];
  if (!armed) {
    armed = true;
    replaceButton.textContent = t("Really replace in files: {0}?", { 0: paths.length });
    return;
  }
  const root = folder;
  const pattern = new RegExp(shown.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), shown.caseSensitive ? "g" : "gi");
  const next = replacement.value;
  let changed = 0;
  let failed = 0;
  replaceButton.disabled = true;
  for (const relative of paths) {
    const path = joinPath(root, relative);
    try {
      const model = models().find((m) => m.uri.fsPath.toLowerCase() === path.toLowerCase());
      if (model) {
        const edits = model.findMatches(shown.query, false, false, shown.caseSensitive, null, false)
          .map((m) => ({ range: m.range, text: next }));
        model.pushEditOperations([], edits, () => null);
      } else {
        const bytes = await invoke<ArrayBuffer>("read_file", { path });
        // non-UTF-8 is left alone, the BOM is kept
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        const result = text.replace(pattern, () => next);
        await invoke("write_file", { path, text: result });
        reloadFile(path, result);
      }
      changed++;
    } catch (e) {
      console.error(relative, e);
      failed++;
    }
  }
  await search();
  say(t("Replaced in files: {0}{1}. Save the open files", { 0: changed, 1: failed ? t(", failed: {0}", { 0: failed }) : "" }));
}

export function initSearch() {
  const q = $<HTMLInputElement>("#q");
  const later = () => {
    disarm();
    replaceButton.disabled = true;
    clearTimeout(timer);
    timer = window.setTimeout(search, 250);
  };
  let back = -1;
  q.oninput = () => { back = -1; later(); };
  q.onkeydown = (e) => {
    if (e.key === "Enter") {
      if (q.value && history[0] !== q.value) history.unshift(q.value);
      search();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      back = Math.max(-1, Math.min(history.length - 1, back + (e.key === "ArrowUp" ? 1 : -1)));
      q.value = history[back] ?? "";
      later();
    }
  };
  $("#q-case").onclick = () => {
    const b = $("#q-case");
    b.ariaPressed = String(b.ariaPressed !== "true");
    search();
  };
  where.oninput = () => { if (hits.length) draw(); };
  replacement.oninput = disarm;
  replaceButton.onclick = replaceAll;
  replaceButton.disabled = true;
  $("#q-info").before(where, replacement, replaceButton);
  addEventListener("nocta:folder", () => { collapsed.clear(); later(); });
}
