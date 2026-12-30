//! Project tasks: package.json scripts, Cargo commands and custom ones in .nocta/tasks.json.
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import { folder } from "../files";
import { picker } from "../palette";
import { runInTerminal } from "../terminal";
import { joinPath, say } from "../ui";
import { register, report } from "./registry";

async function json(name: string): Promise<any> {
  const bytes = await invoke<ArrayBuffer>("read_file", { path: joinPath(folder, name) }).catch(() => null);
  if (!bytes) return null;
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error(t("{name}: invalid JSON", { name })); }
}

async function run() {
  if (!folder) return say(t("Open a folder first"));
  const tasks: [string, string][] = [];
  const custom = await json(".nocta/tasks.json");
  for (const [name, command] of Object.entries(custom ?? {})) if (typeof command === "string") tasks.push([name, command]);
  const pkg = await json("package.json");
  for (const name of Object.keys(pkg?.scripts ?? {})) {
    // the script name comes from someone else's project: only safe characters reach the shell
    if (/^[\w:.-]+$/.test(name)) tasks.push([`npm: ${name}`, `npm run ${name}`]);
  }
  const entries = await invoke<[boolean, string, string][]>("list_dir", { path: folder });
  if (entries.some(([dir, name]) => !dir && name === "Cargo.toml")) {
    for (const c of ["build", "run", "check", "clippy"]) tasks.push([`cargo ${c}`, `cargo ${c}`]);
  }
  if (!tasks.length) return say(t("No tasks: add .nocta/tasks.json like {\"name\": \"command\"}"));
  picker(t("Task"), (q) => tasks.filter(([name]) => name.toLowerCase().includes(q))
    .map(([title, command]) => ({ icon: "run", title, note: command, run: () => runInTerminal(command).catch(report(t("Task"))) })));
}

register({ icon: "run", title: t("Run project task"), key: "Ctrl+Alt+T", run });
