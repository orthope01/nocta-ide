import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { active, folder, save } from "./files";
import { runInTerminal } from "./terminal";
import { say } from "./ui";

// PowerShell doubles every kind of apostrophe inside single quotes
const quote = (s: string) => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;

async function hasFile(name: string) {
  if (!folder) return false;
  const entries = await invoke<[boolean, string, string][]>("list_dir", { path: folder }).catch(() => []);
  return entries.some(([dir, n]) => !dir && n === name);
}

export async function runCurrent() {
  if (!active) return say(t("Open the file you want to run"));
  const path = active;
  await save(path);
  const file = quote(path);
  const ext = path.split(".").pop()!.toLowerCase();
  const commands: Record<string, string> = {
    py: `python ${file}`,
    js: `node ${file}`,
    mjs: `node ${file}`,
    cjs: `node ${file}`,
    ts: `npx tsx ${file}`,
    go: `go run ${file}`,
    c: `clang ${file} -o "$env:TEMP\\nocta_run.exe"; if ($?) { & "$env:TEMP\\nocta_run.exe" }`,
    cpp: `clang++ -std=c++20 -static ${file} -o "$env:TEMP\\nocta_run.exe"; if ($?) { & "$env:TEMP\\nocta_run.exe" }`,
    ps1: `& ${file}`,
    bat: `& ${file}`,
    cmd: `& ${file}`,
    html: `Start-Process ${file}`,
  };
  if (ext === "rs") {
    commands.rs = (await hasFile("Cargo.toml"))
      ? `cargo run --manifest-path ${quote(`${folder}\\Cargo.toml`)}`
      : `rustc ${file} -o "$env:TEMP\\nocta_run.exe"; if ($?) { & "$env:TEMP\\nocta_run.exe" }`;
  }
  const command = commands[ext];
  if (!command) return say(t("I don't know how to run .{0}", { 0: ext }));
  await runInTerminal(command);
}
