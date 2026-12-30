import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { folder } from "./files";
import { restartTerminal, runInTerminal } from "./terminal";
import { $, el, say } from "./ui";

type Config = { vars: [string, string][]; clean: boolean; readOnly: boolean; network: boolean; memory: number };
const blank = (): Config => ({ vars: [], clean: false, readOnly: true, network: false, memory: 4096 });

// stored separately per folder and kept out of the repository
function load(): Config {
  try {
    return { ...blank(), ...JSON.parse(localStorage.getItem(`nocta.env.${folder}`) ?? "{}") };
  } catch {
    return blank();
  }
}

function store(config: Config) {
  try { localStorage.setItem(`nocta.env.${folder}`, JSON.stringify(config)); } catch { say(t("Could not save the variables")); }
}

export const projectEnv = () => {
  const { vars, clean } = folder ? load() : blank();
  return { vars, clean };
};

const toText = (vars: [string, string][]) => vars.map(([k, v]) => `${k}=${v}`).join("\n");

function parse(text: string) {
  const vars = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) vars.set(m[1], m[2].replace(/^(["'])(.*)\1$/, "$2"));
  }
  return [...vars];
}

function check(label: string, checked: boolean, change: (v: boolean) => void) {
  const input = Object.assign(el("input"), { type: "checkbox", checked });
  input.onchange = () => change(input.checked);
  return el("label", "", label, input);
}

function button(label: string, onclick: () => void) {
  const b = el("button", "wide", label);
  b.onclick = onclick;
  return b;
}

export function renderEnv() {
  const box = $("#env-body");
  if (!folder) return box.replaceChildren(el("p", "note", t("Open a folder first")));
  const config = load();
  const update = (patch: Partial<Config>) => store(Object.assign(config, patch));

  const text = Object.assign(el("textarea", "tall"), { value: toText(config.vars), ariaLabel: t("KEY=value"), spellcheck: false });
  text.onchange = () => update({ vars: parse(text.value) });

  const fromFile = button(t("Load from .env"), async () => {
    try {
      const bytes = await invoke<ArrayBuffer>("read_file", { path: `${folder}\\.env` });
      text.value = toText(parse(`${text.value}\n${new TextDecoder().decode(bytes)}`));
      update({ vars: parse(text.value) });
    } catch (e) {
      say(t("Could not read .env: {0}", { 0: e }));
    }
  });

  const memory = Object.assign(el("input"), { type: "number", min: "2048", max: "32768", step: "1024", value: String(config.memory) });
  memory.onchange = () => update({ memory: Number(memory.value) || 4096 });

  box.replaceChildren(
    el("div", "group", t("Project variables")),
    text,
    el("p", "note", t("Stored on this computer without encryption.")),
    fromFile,
    check(t("Clean environment in the terminal"), config.clean, (clean) => update({ clean })),
    button(t("Restart terminal"), restartTerminal),
    button(t("Create .venv (Python)"), () => runInTerminal("python -m venv .venv").then(() => say(t("Restart the terminal after creating it")))),
    el("div", "group", "Windows Sandbox"),
    check(t("Project is read-only"), config.readOnly, (readOnly) => update({ readOnly })),
    check(t("Network access"), config.network, (network) => update({ network })),
    el("label", "", t("Memory, MB"), memory),
    button(t("Open in sandbox"), async () => {
      update({ vars: parse(text.value) });
      try {
        await invoke("sandbox_start", { project: folder, readOnly: config.readOnly, network: config.network, memoryMb: config.memory, env: config.vars });
        say(t("Sandbox is starting"));
      } catch (e) {
        say(`${e}`);
      }
    }),
    el("p", "note", t("The sandbox is a separate virtual machine. A clean environment only hides variables and does not isolate programs.")),
  );
}

export function initEnv() {
  addEventListener("nocta:folder", renderEnv);
}
