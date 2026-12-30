import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { folder, openFile } from "./files";
import { baseName, el, joinPath, overlay, parentDir, row, say } from "./ui";

export type Command = { icon: string; title: string; key?: string; run: () => unknown };

let isOpen = false;

type Item = { icon: string; title: string; note: string; key?: string; run: () => unknown };

export function picker(ariaLabel: string, find: (query: string) => Item[]) {
  if (isOpen) return;
  isOpen = true;
  const { box, close } = overlay(() => { isOpen = false; });
  const input = Object.assign(el("input"), { ariaLabel, spellcheck: false });
  const list = el("ul");
  let items: Item[] = [];
  let selected = 0;
  const pick = (item: Item) => { close(); item.run(); };
  const mark = () => {
    [...list.children].forEach((c, i) => c.classList.toggle("on", i === selected));
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };
  const render = () => {
    items = find(input.value.trim().toLowerCase());
    selected = 0;
    list.replaceChildren(...items.map((item) => {
      const b = row(item.icon, item.title, () => pick(item), item.note);
      if (item.key) b.append(el("kbd", "", item.key));
      return b;
    }));
    mark();
  };
  input.oninput = render;
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) selected = (selected + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
      mark();
    } else if (e.key === "Enter" && items[selected]) pick(items[selected]);
  };
  box.append(input, list);
  render();
  input.focus();
}

export function commandPalette(commands: Command[]) {
  picker(t("Command"), (q) =>
    commands.filter((c) => c.title.toLowerCase().includes(q)).map((c) => ({ ...c, note: "" })));
}

// lower score is better: query letters in order, close together and in the file name
function score(path: string, query: string) {
  const text = path.toLowerCase();
  const nameAt = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) + 1;
  const direct = text.indexOf(query, nameAt);
  if (direct >= 0) return direct - nameAt + text.length / 1000;
  let at = -1;
  let gaps = 0;
  for (const ch of query) {
    const next = text.indexOf(ch, at + 1);
    if (next < 0) return Infinity;
    gaps += next - at - 1;
    at = next;
  }
  return 100 + gaps + text.length / 1000;
}

export async function quickOpen() {
  if (!folder) return say(t("Open a folder first"));
  const root = folder;
  say(t("Reading the file list…"));
  let files: string[];
  try {
    files = await invoke<string[]>("list_files", { root });
  } catch (e) {
    return say(t("Could not get the file list: {0}", { 0: e }));
  }
  say(files.length >= 100_000 ? t("Showing the first 100000 files") : t("Files: {0}", { 0: files.length }));
  picker(t("File name"), (q) => {
    const found = q
      ? files.map((f) => [score(f, q), f] as const).filter(([s]) => s < Infinity).sort((a, b) => a[0] - b[0]).slice(0, 60).map(([, f]) => f)
      : files.slice(0, 60);
    return found.map((f) => ({ icon: "file", title: baseName(f), note: parentDir(f), run: () => openFile(joinPath(root, f)) }));
  });
}
