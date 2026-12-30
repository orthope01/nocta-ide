// "Packs" section of the settings panel: tick, download into settings/packs, then choose.
import { invoke } from "@tauri-apps/api/core";
import { applyIcons, resetIcons } from "./features/icon-packs";
import { t } from "./i18n";
import { REPO } from "./repo";
import { el, say } from "./ui";

const THEMES = ["brush", "thread", "gothic", "bubble"];
const INTROS = [...THEMES, "rain", "wave", "drip", "vortex"];
const ICONS = ["pixel", "matrix", "blocks", "stripes", "tile", "disc", "ring", "duotone", "shadow", "inline", "slant", "sketch", "frame", "dashes", "mass"];
const DONE = "nocta-downloaded";
const ticked = new Set<string>();

const downloaded = (): string[] => {
  try { return JSON.parse(localStorage.getItem(DONE) ?? "[]"); } catch { return []; }
};

/** A theme brings its intro, loading and idle animations. */
async function download(id: string) {
  const [kind, name] = id.split(":");
  if (kind === "icons") return void (await invoke("icon_pack", { repo: REPO, pack: name }));
  const parts = THEMES.includes(name) ? [name, `${name}-load`, `${name}-idle`] : [name];
  for (const pack of parts) await invoke("splash_pack", { repo: REPO, pack });
}

async function downloadTicked(redraw: () => void) {
  if (REPO.startsWith("OWNER/")) return say(t("Set your GitHub repository in src/repo.ts first"));
  if (!ticked.size) return say(t("Tick at least one pack"));
  for (const id of [...ticked]) {
    say(t("Downloading {0}…", { 0: id }));
    try {
      await download(id);
      localStorage.setItem(DONE, JSON.stringify([...new Set([...downloaded(), id])]));
      ticked.delete(id);
    } catch (e) {
      return say(t("Could not download {0}: {1}", { 0: id, 1: e }));
    }
  }
  say(t("Packs downloaded"));
  redraw();
}

function chooser(label: string, key: string, names: string[]) {
  const select = el("select");
  for (const name of ["default", ...names])
    select.append(Object.assign(el("option", "", name), { value: name }));
  select.value = localStorage.getItem(key) ?? "default";
  select.onchange = async () => {
    try {
      if (key === "nocta-icons-name") {
        if (select.value === "default") resetIcons();
        else applyIcons(await invoke<[string, string][]>("icon_pack", { repo: REPO, pack: select.value }));
      }
      localStorage.setItem(key, select.value);
    } catch (e) {
      say(`${e}`);
    }
  };
  return el("label", "", label, select);
}

export function packSection(redraw: () => void): HTMLElement[] {
  const have = downloaded();
  const of = (kind: string, names: string[]) => names.filter((n) => have.includes(`${kind}:${n}`));
  const boxes = [...INTROS.map((n) => `anim:${n}`), ...ICONS.map((n) => `icons:${n}`)].map((id) => {
    const box = Object.assign(el("input"), { type: "checkbox", checked: ticked.has(id), onchange: () => { if (box.checked) ticked.add(id); else ticked.delete(id); } });
    const [kind, name] = id.split(":");
    const title = `${kind === "icons" ? t("Icons") : t("Animation")}: ${name}${have.includes(id) ? " ✓" : ""}`;
    return el("label", "", title, box);
  });
  const button = el("button", "wide", t("Download ticked packs"));
  button.onclick = () => downloadTicked(redraw);
  const themes = of("anim", THEMES);
  return [
    el("div", "group", t("Packs")),
    ...boxes,
    button,
    chooser(t("Intro"), "nocta-splash-pack", of("anim", INTROS)),
    chooser(t("Loading"), "nocta-load-pack", themes),
    chooser(t("Idle"), "nocta-idle-pack", themes),
    chooser(t("Icons"), "nocta-icons-name", of("icons", ICONS)),
  ];
}
