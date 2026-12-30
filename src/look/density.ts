import { t } from "../i18n";
//! Interface density: all window sizes are set here and passed to CSS variables.
const PRESETS = {
  compact: { title: t("Compact"), header: 38, rail: 48, footer: 24, row: 24, control: 28, font: 13, pad: 8, side: 260 },
  comfortable: { title: t("Comfortable"), header: 44, rail: 56, footer: 28, row: 30, control: 32, font: 13.5, pad: 12, side: 300 },
  spacious: { title: t("Spacious"), header: 50, rail: 64, footer: 32, row: 36, control: 38, font: 14.5, pad: 16, side: 340 },
};
export type Density = keyof typeof PRESETS;
export const densities = Object.entries(PRESETS).map(([id, p]) => ({ id: id as Density, title: p.title }));
const KEY = "nocta-density";

export function setDensity(id: Density) {
  const { title: _, ...sizes } = PRESETS[id];
  for (const [name, value] of Object.entries(sizes))
    document.documentElement.style.setProperty(`--d-${name}`, `${value}px`);
  try { localStorage.setItem(KEY, id); } catch { /* choice lasts until exit */ }
}

export function initDensity() {
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* use the normal one */ }
  setDensity(saved && saved in PRESETS ? (saved as Density) : "comfortable");
}
