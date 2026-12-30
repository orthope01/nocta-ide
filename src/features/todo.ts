//! All TODO, FIXME and HACK marks in the project.
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import { folder, openFile } from "../files";
import { picker } from "../palette";
import { joinPath, say } from "../ui";
import { register } from "./registry";

type Hit = { path: string; line: number; column: number; length: number; text: string };

async function run() {
  if (!folder) return say(t("Open a folder first"));
  const root = folder;
  const hits: Hit[] = [];
  // searches run one at a time: a new request cancels the previous one on the Rust side
  for (const query of ["TODO", "FIXME", "HACK"]) {
    say(t("Searching {0}…", { 0: query }));
    hits.push(...await invoke<Hit[]>("search_text", { root, query, caseSensitive: true }));
  }
  say(t("Notes found: {0}", { 0: hits.length }));
  picker(t("Code notes"), (q) => hits.filter((h) => `${h.path} ${h.text}`.toLowerCase().includes(q)).slice(0, 200)
    .map((h) => ({ icon: "goto", title: h.text.trim(), note: `${h.path}:${h.line}`, run: () => openFile(joinPath(root, h.path), h) })));
}

register({ icon: "search", title: t("TODO marks in project"), key: "Ctrl+Alt+D", run });
