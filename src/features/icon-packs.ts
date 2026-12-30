// Icon packs: downloaded into settings/packs/icons, the active one is cached in localStorage.
import { t } from "../i18n";
import { picker } from "../palette";
import { REPO } from "../repo";
import { say } from "../ui";
import { register } from "./registry";

const BASE = `https://raw.githubusercontent.com/${REPO}/packs/icon-packs`;
const KEY = "nocta-icon-pack";
let icons: Record<string, string> = {};

function swap(img: HTMLImageElement) {
  const own = img.dataset.icon ?? /^\/icons\/([\w-]+)\.svg$/.exec(img.getAttribute("src") ?? "")?.[1];
  if (!own) return;
  img.dataset.icon = own;
  const next = icons[own] ?? `/icons/${own}.svg`;
  if (img.getAttribute("src") !== next) img.src = next;
}
const swapAll = () => document.querySelectorAll("img").forEach(swap);

async function get(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GitHub: ${response.status}`);
  return response.text();
}

async function install(pack: string, names: string[]) {
  say(t("Loading pack {0}…", { 0: pack }));
  try {
    const entries = await Promise.all(names.map(async (n) =>
      [n, `data:image/svg+xml,${encodeURIComponent(await get(`${BASE}/${pack}/${n}.svg`))}`] as const));
    icons = Object.fromEntries(entries);
    localStorage.setItem(KEY, JSON.stringify(icons));
    swapAll();
    say(t("Pack {0} installed", { 0: pack }));
  } catch (e) {
    say(t("The pack did not load: {0}", { 0: e }));
  }
}

async function choose() {
  try {
    const index: { packs: string[]; icons: string[] } = JSON.parse(await get(`${BASE}/index.json`));
    picker(t("Icon pack"), (q) => index.packs.filter((p) => p.includes(q))
      .map((p) => ({ icon: "download", title: p, note: "", run: () => install(p, index.icons) })));
  } catch (e) {
    say(t("The pack list did not load: {0}", { 0: e }));
  }
}

/** Used by the settings panel: the files come from settings/packs/icons. */
export function applyIcons(files: [string, string][]) {
  icons = Object.fromEntries(files.map(([name, svg]) => [name, `data:image/svg+xml,${encodeURIComponent(svg)}`]));
  localStorage.setItem(KEY, JSON.stringify(icons));
  swapAll();
}

export function resetIcons() {
  icons = {};
  localStorage.removeItem(KEY);
  swapAll();
}

try { icons = JSON.parse(localStorage.getItem(KEY) ?? "{}"); } catch { /* default icons */ }
new MutationObserver(swapAll).observe(document.body, { childList: true, subtree: true });
swapAll();
register({ icon: "download", title: t("Icon packs: choose"), run: choose });
register({ icon: "close", title: t("Icon packs: default"), run: () => { icons = {}; localStorage.removeItem(KEY); swapAll(); } });
