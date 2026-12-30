import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { folder, openFile } from "./files";
import { $, baseName, el, iconButton, joinPath, parentDir, row, say } from "./ui";

type Change = { path: string; old: string | null; index: string; work: string };
type Status = { root: string; branch: string; changes: Change[] };

let request = 0;
let message = "";
let filter = "";
let busy = false;
const find = Object.assign(el("input"), { ariaLabel: t("Filter files"), spellcheck: false });

async function act(command: string, args: Record<string, unknown>) {
  // a second action during the first would collide with index.lock
  if (busy) return false;
  busy = true;
  try {
    await invoke(command, args);
    await refreshGit();
    return true;
  } catch (e) {
    say(`git: ${e}`);
    return false;
  } finally {
    busy = false;
  }
}

function group(title: string, status: Status, list: Change[], staged: boolean) {
  if (!list.length) return [];
  const paths = (c: Change) => (c.old ? [c.old, c.path] : [c.path]);
  const toggle = (files: string[]) => act("git_stage", { root: status.root, paths: files, stage: !staged });
  const [glyph, label] = staged ? ["minus", t("Remove from commit")] : ["plus", t("Add to commit")];
  const head = el("div", "group", `${title}: ${list.length}`, iconButton(glyph, t("{0} all", { 0: label }), () => toggle(list.flatMap(paths))));
  return [head, ...list.slice(0, 500).map((c) => {
    const isDir = c.path.endsWith("/");
    const code = staged ? c.index : c.work;
    const open = row(isDir ? "folder" : "file", baseName(c.path), () => {
      if (!isDir && code !== "D") openFile(joinPath(status.root, c.path.replaceAll("/", status.root.includes("\\") ? "\\" : "/")));
    }, t("{0}  {1}", { 0: code === "?" ? t("new") : code, 1: parentDir(c.path.replace(/\/$/, "")) }));
    open.title = c.path;
    return el("div", "change", open, iconButton(glyph, label, () => toggle(paths(c))));
  })];
}

export async function refreshGit() {
  const id = ++request;
  const body = $("#git-body");
  const info = $("#git-info");
  const branch = $("#st-branch");
  if (!folder) {
    info.textContent = t("Open a folder first");
    return;
  }
  let status: Status | null;
  try {
    status = await invoke<Status | null>("git_status", { root: folder });
  } catch (e) {
    if (id === request) info.textContent = `git: ${e}`;
    return;
  }
  if (id !== request) return;
  branch.hidden = !status;
  // change counter on the panel icon
  $("#r-git").dataset.badge = status?.changes.length ? String(Math.min(status.changes.length, 99)) : "";
  if (!status) {
    info.textContent = t("This is not a repository");
    const init = el("button", "wide", t("Create repository"));
    init.onclick = () => act("git_init", { root: folder });
    body.replaceChildren(init);
    return;
  }
  branch.querySelector("b")!.textContent = status.branch;
  info.textContent = status.changes.length ? "" : t("No changes");
  const matching = status.changes.filter((c) => c.path.toLowerCase().includes(filter));
  const staged = matching.filter((c) => c.index !== " " && c.index !== "?");
  const unstaged = matching.filter((c) => c.work !== " ");

  const text = Object.assign(el("textarea"), { ariaLabel: t("Commit message"), value: message });
  const count = el("p", "note");
  const measure = () => {
    const first = text.value.split("\n")[0].length;
    count.textContent = t("Subject: {0} chars{1} · Ctrl+Enter to commit", { 0: first, 1: first > 72 ? t(" (longer than 72)") : "" });
  };
  text.oninput = () => { message = text.value; measure(); };
  text.onkeydown = (e) => { if (e.ctrlKey && e.key === "Enter") commit.click(); };
  measure();
  const commit = el("button", "wide", t("Commit"));
  commit.disabled = !status.changes.some((c) => c.index !== " " && c.index !== "?");
  commit.onclick = async () => {
    if (!message.trim()) return say(t("Write a commit message"));
    const sent = message;
    message = "";
    if (await act("git_commit", { root: status.root, message: sent })) say(t("Commit created"));
    else {
      message = sent;
      text.value = sent;
    }
  };
  body.replaceChildren(
    ...(status.changes.length ? [text, count, commit] : []),
    ...group(t("Ready to commit"), status, staged, true),
    ...group(t("Changes"), status, unstaged, false),
  );
}

export function initGit() {
  $("#git-info").before(find);
  find.oninput = () => { filter = find.value.trim().toLowerCase(); refreshGit(); };
  $("#git-tools").append(iconButton("refresh", t("Refresh"), refreshGit));
  addEventListener("nocta:folder", () => { message = ""; refreshGit(); });
  addEventListener("nocta:changed", () => refreshGit());
  addEventListener("focus", () => { if (folder) refreshGit(); });
}
