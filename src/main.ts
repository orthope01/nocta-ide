import { initLog } from "./log";
import { t } from "./i18n";
import "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { initChat } from "./chat";
import { initCopilot, signIn, signOut } from "./copilot";
import { initEnv, renderEnv } from "./env";
import { initExtensions, installVsix, showCatalog } from "./extensions";
import { fetchMissing, initLoads } from "./loads";
import { findReferences, initLsp, restartServers } from "./lsp";
import { initPackages, renderDeps } from "./packages";
import { closeDoc, collapseAll, createEntry, editorAction, forgetAll, hasUnsaved, initFiles, openFolder, refreshTree, restoreRecovery, restoreSession, openFile, split, save, saveAll, show } from "./files";
import { initWatchdog } from "./watchdog";
import { initLayout } from "./layout";
import { initConfig,  } from "./config";
import { goodbye } from "./bye";
import { initExtra } from "./extra";
import { initProblems, showProblems } from "./problems";
import { initGit, refreshGit } from "./git";
import { commandPalette, quickOpen, type Command } from "./palette";
import { runCurrent } from "./run";
import { initDebug } from "./debug";
import { registry } from "./features";
import { editKeys, initKeys } from "./keybindings";
import { initSearch } from "./search";
import { renderSettings, setSetting, settings } from "./settings";
import { toggleTerminal } from "./terminal";
import { $, el, icon, iconButton, say } from "./ui";

const app = $("#app");
const win = getCurrentWindow();

// the start page opens by itself only on the very first launch
function firstRun() {
  try {
    if (localStorage.getItem("nocta.seen")) return;
    localStorage.setItem("nocta.seen", "0.1.0");
  } catch { /* without storage the page will show again */ }
  $("#welcome").hidden = false;
}

// sharp start and soft stop: the window drops in from the top
function enter() {
  if (app.classList.contains("in")) return;
  app.classList.add("in");
  if (settings.animations) {
    app.animate({ transform: ["translateY(-101%)", "translateY(0)"] }, { duration: 620, easing: "cubic-bezier(.16,1,.3,1)" });
  }
  firstRun();
  restoreSession().catch((e) => say(String(e))).then(restoreRecovery);
  // if something failed to download on the splash screen, it continues in the background
  fetchMissing();
}
Object.assign(window, { enter });
type View = "files" | "search" | "git" | "chat" | "pkg" | "env" | "ext" | "debug" | "settings";
let view: View = "files";

function openView(next: View, toggle = false) {
  const hide = toggle && next === view && !app.classList.contains("no-side");
  app.classList.toggle("no-side", hide);
  view = next;
  app.classList.toggle("wide-side", next === "chat");
  for (const v of ["files", "search", "git", "chat", "pkg", "env", "ext", "debug", "settings"]) {
    $(`#v-${v}`).hidden = v !== next;
    $(`#r-${v}`).classList.toggle("on", !hide && v === next);
  }
  if (hide) return;
  try { localStorage.setItem("nocta-view", next); } catch { /* the view will not be remembered */ }
  if (next === "search") $("#q").focus();
  if (next === "git") refreshGit();
  if (next === "settings") renderSettings();
  if (next === "chat") $("#chat-input").focus();
  if (next === "pkg") renderDeps();
  if (next === "env") renderEnv();
  if (next === "ext") {
    showCatalog();
    $("#ext-q").focus();
  }
}

const toggleSidebar = () => openView(view, true);
const zoom = (step: number) => {
  setSetting("fontSize", Math.min(28, Math.max(10, settings.fontSize + step)));
  if (view === "settings") renderSettings();
};

const commands: Command[] = [
  { icon: "folder-open", title: t("Open folder"), key: "Ctrl+O", run: openFolder },
  { icon: "file", title: t("Go to file"), key: "Ctrl+P", run: quickOpen },
  { icon: "file-plus", title: t("New file"), key: "Ctrl+N", run: () => createEntry(false) },
  { icon: "folder-plus", title: t("New folder"), run: () => createEntry(true) },
  { icon: "save", title: t("Save"), key: "Ctrl+S", run: () => save() },
  { icon: "save-all", title: t("Save all"), run: saveAll },
  { icon: "close", title: t("Close tab"), key: "Ctrl+W", run: () => closeDoc() },
  { icon: "refresh", title: t("Refresh file tree"), run: refreshTree },
  { icon: "collapse", title: t("Collapse all folders"), run: collapseAll },
  { icon: "search", title: t("Search in project"), key: "Ctrl+Shift+F", run: () => openView("search") },
  { icon: "git", title: t("Git: changes"), key: "Ctrl+Shift+G", run: () => openView("git") },
  { icon: "run", title: t("Run current file"), key: "F5", run: runCurrent },
  { icon: "terminal", title: t("Toggle terminal"), key: "Ctrl+`", run: toggleTerminal },
  { icon: "sidebar", title: t("Toggle sidebar"), key: "Ctrl+B", run: toggleSidebar },
  { icon: "undo", title: t("Undo"), run: () => editorAction("undo") },
  { icon: "redo", title: t("Redo"), run: () => editorAction("redo") },
  { icon: "search", title: t("Find in file"), run: () => editorAction("actions.find") },
  { icon: "rename", title: t("Replace in file"), run: () => editorAction("editor.action.startFindReplaceAction") },
  { icon: "goto", title: t("Go to line"), run: () => editorAction("editor.action.gotoLine") },
  { icon: "format", title: t("Format document"), run: () => editorAction("editor.action.formatDocument") },
  { icon: "comment", title: t("Comment line"), run: () => editorAction("editor.action.commentLine") },
  { icon: "wrap", title: t("Word wrap"), run: () => setSetting("wordWrap", !settings.wordWrap) },
  { icon: "map", title: t("Minimap"), run: () => setSetting("minimap", !settings.minimap) },
  { icon: "zoom-in", title: t("Larger font"), key: "Ctrl+=", run: () => zoom(1) },
  { icon: "zoom-out", title: t("Smaller font"), key: "Ctrl+-", run: () => zoom(-1) },
  { icon: "cpu", title: t("Copilot: chat"), key: "Ctrl+Shift+I", run: () => openView("chat") },
  { icon: "key", title: t("Copilot: sign in to GitHub"), run: signIn },
  { icon: "lock", title: t("Copilot: sign out"), run: signOut },
  { icon: "library", title: t("Packages and languages"), run: () => openView("pkg") },
  { icon: "sandbox", title: t("Environment and sandbox"), run: () => openView("env") },
  { icon: "extensions", title: t("Extensions"), key: "Ctrl+Shift+X", run: () => openView("ext") },
  { icon: "package", title: t("Install extension from .vsix"), run: installVsix },
  { icon: "link", title: t("Find all references"), key: "Shift+F12", run: findReferences },
  { icon: "goto", title: t("Go to definition"), key: "F12", run: () => editorAction("editor.action.revealDefinition") },
  { icon: "rename", title: t("Rename symbol"), key: "F2", run: () => editorAction("editor.action.rename") },
  { icon: "refresh", title: t("Restart language servers"), run: restartServers },
  { icon: "split", title: t("Split editor"), key: "Ctrl+\\", run: () => split() },
  { icon: "keyboard", title: t("Custom key bindings (keys.json)"), run: () => openConfig("keys.json") },
  { icon: "settings", title: t("Open settings.json"), run: () => openConfig("settings.json") },
  { icon: "warning", title: t("Problems"), key: "Ctrl+Shift+M", run: showProblems },
  { icon: "settings", title: t("Settings"), key: "Ctrl+,", run: () => openView("settings") },
];
commands.push(...registry);
commands.push(
  { icon: "keyboard", title: t("Key bindings editor"), run: editKeys },
  { icon: "keyboard", title: t("Command palette"), run: () => palette() },
);
const VIEWS: [View, string][] = [["files", t("Explorer")], ["search", t("Search")], ["git", "Git"], ["chat", "Copilot"], ["pkg", t("Packages")], ["env", t("Environment")], ["ext", t("Extensions")], ["debug", t("Debug")]];
commands.push(
  ...VIEWS.map(([id, name], i) => ({ icon: "sidebar", title: t("Panel: {0}", { 0: name }), key: `Alt+${i + 1}`, run: () => openView(id) })),
  { icon: "zoom-in", title: t("Default font size"), key: "Ctrl+0", run: () => { setSetting("fontSize", 14); if (view === "settings") renderSettings(); } },
  { icon: "file", title: t("Back to editor"), key: "Alt+E", run: () => document.querySelector<HTMLElement>("#editor textarea")?.focus() },
);

// recent commands come first in the palette
const RECENT = "nocta-recent-commands";
function recent(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT) ?? "[]"); } catch { return []; }
}
const palette = () => {
  const order = recent();
  const rank = (c: Command) => (order.includes(c.title) ? order.indexOf(c.title) : order.length);
  commandPalette([...commands].sort((a, b) => rank(a) - rank(b)).map((c) => ({ ...c, run: () => {
    try { localStorage.setItem(RECENT, JSON.stringify([c.title, ...order.filter((t) => t !== c.title)].slice(0, 8))); } catch { /* no history */ }
    return c.run();
  } })));
};

function rail(id: string, glyph: string, title: string, onclick?: () => void) {
  const b = el("button", "", icon(glyph));
  b.id = id;
  b.title = b.ariaLabel = title;
  if (onclick) b.onclick = onclick;
  else b.disabled = true;
  return b;
}
const settingsButton = rail("r-settings", "settings", t("Settings"), () => openView("settings", true));
$("#rail").append(
  rail("r-files", "files", t("Explorer"), () => openView("files", true)),
  rail("r-search", "search", t("Search"), () => openView("search", true)),
  rail("r-git", "git", "Git", () => openView("git", true)),
  rail("r-chat", "cpu", "Copilot", () => openView("chat", true)),
  rail("r-pkg", "library", t("Packages and languages"), () => openView("pkg", true)),
  rail("r-env", "sandbox", t("Environment and sandbox"), () => openView("env", true)),
  rail("r-ext", "extensions", t("VSIX extensions"), () => openView("ext", true)),
  rail("r-run", "run", t("Run current file (F5)"), runCurrent),
  rail("r-debug", "debug", t("Debug"), () => openView("debug", true)),
  rail("r-term", "terminal", t("Terminal"), toggleTerminal),
  settingsButton,
);
settingsButton.classList.add("push");
$("#r-files").classList.add("on");
initDebug();
// previous side panel; others wait for settings to load and open on click
try {
  const last = localStorage.getItem("nocta-view");
  if (last === "search" || last === "debug") openView(last);
} catch { /* start with the explorer */ }

// the status bar is clickable: position, language
for (const [id, title, run] of [
  ["#st-pos", t("Go to line"), () => editorAction("editor.action.gotoLine")],
  ["#st-lang", t("All commands"), palette],
] as const) {
  const item = $(id);
  item.title = title;
  item.style.cursor = "pointer";
  item.onclick = run;
}

$("#actions").append(
  iconButton("command", t("Commands (Ctrl+Shift+P)"), palette),
  iconButton("search", t("Go to file (Ctrl+P)"), quickOpen),
  iconButton("save", t("Save (Ctrl+S)"), () => save()),
  iconButton("undo", t("Undo"), () => editorAction("undo")),
  iconButton("redo", t("Redo"), () => editorAction("redo")),
  iconButton("run", t("Run (F5)"), runCurrent),
  iconButton("sidebar", t("Sidebar (Ctrl+B)"), toggleSidebar),
  iconButton("panel", t("Terminal (Ctrl+`)"), toggleTerminal),
);

// Windows does not animate frameless windows, so minimizing is drawn by hand
const sunk = { transform: "translateY(45%) scale(.55)", opacity: 0 };
const rest = { transform: "none", opacity: 1 };
let away = false;
let leaving = false;

async function minimize() {
  if (leaving) return;
  if (!settings.animations) return win.minimize();
  leaving = true;
  app.style.transformOrigin = "50% 100%";
  const down = app.animate([rest, sunk], { duration: 220, easing: "cubic-bezier(.5,0,.9,.4)", fill: "forwards" });
  try {
    await down.finished;
    await win.minimize();
    away = true;
    // the window is already hidden: reset state so it does not stay transparent
    await new Promise((r) => setTimeout(r, 250));
  } catch (e) {
    say(t("Could not minimize: {0}", { 0: e }));
  } finally {
    down.cancel();
    leaving = false;
  }
}

function comeBack() {
  if (!away) return;
  away = false;
  app.animate([sunk, rest], { duration: 320, easing: "cubic-bezier(.16,1,.3,1)" });
}
win.onFocusChanged(({ payload }) => { if (payload) comeBack(); });

$("#min").onclick = minimize;
$("#max").onclick = () => win.toggleMaximize();
$("#close").onclick = () => win.close();
$("#home").onclick = () => { show(""); $("#welcome").hidden = false; };

initLog();
initWatchdog();
initLayout();
initConfig().catch((e) => say(t("Settings: {0}", { 0: e })));
initExtra();
initProblems();
initLoads();
initFiles();
initSearch();
initGit();
initLsp();
initCopilot();
initChat();
initPackages();
initEnv();
initExtensions();
// in case the window was shown before this script loaded
win.isVisible().then((v) => { if (v) enter(); });

async function openConfig(name: string) {
  const dir = await invoke<string>("config_dir");
  await openFile(`${dir}\\${name}`);
}

initKeys(commands, [["Ctrl+Shift+P", t("Command palette")], ["F1", t("Command palette")], ["Ctrl+Shift+S", t("Save all")]]).catch((e) => say(t("Keys: {0}", { 0: e })));

addEventListener("contextmenu", (e) => {
  if (!(e.target as HTMLElement).closest("input,textarea,#editor,section")) e.preventDefault();
});

let warned = false;
let closing = false;
async function quit() {
  if (closing) return;
  closing = true;
  await goodbye();
  await win.destroy();
}
win.onCloseRequested(async (e) => {
  if (!hasUnsaved() || warned) {
    e.preventDefault();
    if (warned) await forgetAll();
    return quit();
  }
  e.preventDefault();
  warned = true;
  say(t("There are unsaved files. Close again to quit without saving."));
  setTimeout(() => { warned = false; }, 4000);
});
