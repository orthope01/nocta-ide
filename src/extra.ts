import { t } from "./i18n";
//! Git (pull, push, branches, diff) and project-wide replace.
import { invoke } from "@tauri-apps/api/core";
import { folder, reloadFile, saveAll } from "./files";
import { refreshGit } from "./git";
import { $, askText, confirmBox, el, iconButton, overlay, row, say } from "./ui";

const git = (op: string, arg = "") => invoke<string>("git_do", { root: folder, op, arg });

async function run(op: string, arg = "") {
  if (!folder) return say(t("Open a folder first"));
  say(`git ${op}…`);
  try {
    await git(op, arg);
    say(t("git {0}: done", { 0: op }));
  } catch (e) {
    say(`git ${op}: ${e}`);
  }
  refreshGit();
}

async function diff() {
  if (!folder) return say(t("Open a folder first"));
  try {
    await saveAll();
    const text = await git("diff");
    const { box } = overlay();
    const pre = el("pre");
    for (const line of (text || t("No changes in tracked files")).split("\n").slice(0, 5000)) {
      const span = el("span", "", `${line}\n`);
      if (line[0] === "+") span.style.color = "#7ee787";
      if (line[0] === "-") span.style.color = "#ff7b72";
      pre.append(span);
    }
    box.style.width = "min(900px,92vw)";
    box.tabIndex = -1;
    box.append(pre);
    box.focus();
  } catch (e) {
    say(`git diff: ${e}`);
  }
}

async function branches() {
  if (!folder) return say(t("Open a folder first"));
  try {
    const list = (await git("branches")).split("\n").filter(Boolean);
    const { box, close } = overlay();
    box.append(
      ...list.map((name) => row("branch", name, async () => { close(); await saveAll(); run("switch", name); })),
      row("plus", t("New branch"), async () => {
        close();
        const name = (await askText(t("New branch name")))?.trim();
        if (name) run("create", name);
      }),
    );
    box.querySelector("button")?.focus();
  } catch (e) {
    say(t("Branches: {0}", { 0: e }));
  }
}

async function replaceAll() {
  const query = $<HTMLInputElement>("#q").value;
  if (!folder || !query) return say(t("Enter what to search for"));
  const next = await askText(t("Replace “{0}” with", { 0: query }));
  if (next === null) return;
  await saveAll();
  const caseSensitive = $("#q-case").getAttribute("aria-pressed") === "true";
  const hits = await invoke<{ path: string }[]>("search_text", { root: folder, query, caseSensitive });
  const paths = [...new Set(hits.map((h) => h.path))];
  if (!paths.length || !(await confirmBox(t("Change files: {0}? This can only be undone with Git.", { 0: paths.length }), t("Replace")))) return;
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "g" : "gi");
  let done = 0;
  for (const path of paths) {
    try {
      const bytes = await invoke<ArrayBuffer>("read_file", { path });
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      const changed = text.replace(pattern, () => next);
      await invoke("write_file", { path, text: changed });
      reloadFile(path, changed);
      done++;
    } catch (e) {
      console.error(path, e);
    }
  }
  // search returns a limited number of matches, so a large project may need another run
  say(t("Files changed: {0} of {1}. Search again to check the rest.", { 0: done, 1: paths.length }));
}

export function initExtra() {
  $("#git-tools").append(
    iconButton("eye", "Diff", diff),
    iconButton("branch", t("Branches"), branches),
    iconButton("download", "Pull", () => run("pull")),
    iconButton("upload", "Push", () => run("push")),
  );
  const button = el("button", "wide", t("Replace in all files"));
  button.onclick = () => replaceAll().catch((e) => say(String(e)));
  $("#q-info").before(button);
}
