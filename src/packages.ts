import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { startCopilot, stopCopilot } from "./copilot";
import { hideLoad } from "./loads";
import { folder } from "./files";
import { restartServers, stopServers } from "./lsp";
import { runInTerminal } from "./terminal";
import { $, confirmBox, el, iconButton, say, keyed, type Keyed } from "./ui";

type Kind = "npm" | "cargo" | "pip";
type Manifest = { kind: Kind; deps: [string, string][] };
type Package = { name: string; version: string; description: string };

const quote = (s: string) => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
const COMMANDS: Record<Kind, [add: string, remove: string]> = {
  npm: ["npm install", "npm uninstall"],
  cargo: ["cargo add", "cargo remove"],
  pip: ["python -m pip install", "python -m pip uninstall"],
};

async function change(kind: Kind, name: string, remove: boolean) {
  // the name comes from the network or a project file, so it is checked strictly
  if (!/^(@[\w.-]+\/)?[A-Za-z0-9][\w.-]*$/.test(name)) return say(t("Invalid package name"));
  if (remove && !(await confirmBox(t("Remove {0}?", { 0: name }), t("Remove")))) return;
  await runInTerminal(`Set-Location -LiteralPath ${quote(folder)}; ${COMMANDS[kind][remove ? 1 : 0]} ${quote(name)}`);
  say(t("The command runs in the terminal. Refresh the list afterwards."));
}

function card(title: string, note: string, action: Node) {
  return el("div", "card", el("div", "", el("b", "", title), el("small", "", note)), action);
}

let request = 0;
async function search() {
  const query = $<HTMLInputElement>("#pkg-q").value.trim();
  const kind = $<HTMLSelectElement>("#pkg-kind").value as Kind;
  const id = ++request;
  const box = $("#pkg-found");
  if (!query) return box.replaceChildren();
  box.replaceChildren(el("p", "note", t("Searching…")));
  try {
    const found = await invoke<Package[]>("registry_search", { kind, query });
    if (id !== request) return;
    box.replaceChildren(...found.map((p) =>
      card(p.name, `${p.version} ${p.description}`, iconButton("download", t("Add to project"), () => {
        if (!folder) return say(t("Open a folder first"));
        change(kind, p.name, false);
      }))));
    if (!found.length) box.append(el("p", "note", kind === "pip" ? t("PyPI searches by exact name only") : t("Nothing found")));
  } catch (e) {
    if (id === request) box.replaceChildren(el("p", "note", t("Search failed: {0}", { 0: e })));
  }
}

let seen = "";
let drawing = 0;
export async function renderDeps(manifests?: Manifest[]) {
  // the panel may have been filled before the first load finished
  if (!manifests) languageTools();
  const box = $("#pkg-deps");
  if (!folder) return box.replaceChildren(el("p", "note", t("Open a folder to see dependencies")));
  const id = ++drawing;
  const list = manifests ?? await invoke<Manifest[]>("list_deps", { root: folder }).catch((e) => (say(String(e)), []));
  if (id !== drawing) return;
  seen = JSON.stringify(list);
  const items: Keyed[] = list.flatMap((m) => [
    [m.kind, String(m.deps.length), () => el("div", "group", `${m.kind}: ${m.deps.length}`)] as Keyed,
    ...m.deps.map(([name, version]): Keyed =>
      [`${m.kind}/${name}`, version, () => card(name, version, iconButton("trash", t("Remove"), () => change(m.kind, name, true)))]),
  ]);
  if (!list.length) items.push(["none", "", () => el("p", "note", t("No package.json, Cargo.toml or requirements.txt"))]);
  keyed(box, items);
}

let watching = false;
async function watch() {
  if (watching || !folder || $("#v-pkg").hidden) return;
  watching = true;
  try {
    const list = await invoke<Manifest[]>("list_deps", { root: folder });
    if (JSON.stringify(list) !== seen) await renderDeps(list);
  } catch { /* the file may be being written right now */ }
  watching = false;
}

const TITLES: [name: string, title: string, note: string][] = [
  ["copilot", "GitHub Copilot", t("suggestions and chat")],
  ["pyright", "Pyright", "Python"],
  ["clangd", "clangd", t("C and C++")],
  ["python", "Python", t("running .py")],
  ["llvm-mingw", t("C and C++ compiler"), t("clang, run with F5")],
  ["rust-analyzer", "rust-analyzer", "Rust"],
  ["node", "Node.js", t("needed for servers and npm")],
  ["git", "Git", t("Git panel and terminal")],
  ["ripgrep", "ripgrep", t("search from the terminal")],
];
const busy = new Set<string>();

async function install(key: string, title: string, job: () => Promise<unknown>) {
  if (busy.has(key)) return;
  busy.add(key);
  await languageTools();
  say(t("Downloading: {0}…", { 0: title }));
  // Windows will not let a running program be overwritten
  if (key === "copilot") stopCopilot();
  else stopServers();
  try {
    await job();
    say(t("Done: {0}", { 0: title }));
  } catch (e) {
    say(`${title}: ${e}`);
  }
  busy.delete(key);
  hideLoad();
  restartServers();
  if (key === "copilot" || key === "all") await startCopilot();
  await languageTools();
}

async function languageTools() {
  // only the IDE's own copies: system installs do not count here
  const own = new Map(await invoke<[string, boolean][]>("tools_status").catch((e) => (say(String(e)), [])));
  const button = (key: string, title: string, job: () => Promise<unknown>) => {
    const have = own.get(key);
    const b = iconButton(have ? "check" : "download", have ? t("Installed, click to update") : t("Install"), () => install(key, title, job));
    b.disabled = busy.has(key);
    return b;
  };
  keyed($("#pkg-tools-list"), [
    ["head", String(busy.has("all")), () =>
      el("div", "group", t("Languages, tools and AI"), button("all", t("everything missing"), () => invoke("bootstrap")))],
    ...TITLES.map(([name, title, note]): Keyed => [name, `${own.get(name)}|${busy.has(name)}`, () =>
      card(title, t("{0} · {1}", { 0: own.get(name) ? t("✓ installed") : t("not installed"), 1: note }),
        button(name, title, () => invoke("install_tool", { name })))]),
    ["note", "", () => el("p", "note", t("The IDE downloads its own copies even if the system already has them. Go needs gopls in PATH."))],
  ]);
}

export function initPackages() {
  let timer = 0;
  const later = () => {
    clearTimeout(timer);
    timer = window.setTimeout(search, 350);
  };
  $("#pkg-q").oninput = later;
  $("#pkg-kind").onchange = later;
  $("#pkg-tools").append(iconButton("refresh", t("Refresh list"), () => { renderDeps(); }));
  languageTools();
  listen("boot-done", () => { languageTools(); });
  // dependencies and tools change from the terminal and in the background: the panel watches
  setInterval(watch, 2000);
  addEventListener("nocta:folder", () => { renderDeps(); });
}
