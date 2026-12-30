import { t as tr, locale } from "./i18n";
//! Copilot limits: a water sphere and a popup. Data comes from the language server (checkQuota).
import { checkQuota, copilotState } from "./copilot";
import { settings } from "./settings";
import { $, el } from "./ui";

type Snap = { percentRemaining: number; unlimited: boolean; entitlement?: number; quotaRemaining?: number };
type Quota = { chat?: Snap; completions?: Snap; premiumInteractions?: Snap; resetDate?: string; resetDateUtc?: string; copilotPlan?: string };

let data: Quota | undefined;
let problem = tr("Not checked yet");
let asked = 0;
let checked = 0;
let level = 0;
let splash = 0;

const orb = el("button", "");
const canvas = el("canvas");
const pop = el("div", "quota-pop");
canvas.width = canvas.height = 68;

function rows() {
  if (!data) return [];
  const list: [string, Snap | undefined, string][] = [
    [tr("Chat and agent"), data.chat, tr("credits")],
    [tr("Completions"), data.completions, tr("requests")],
    [tr("Premium models"), data.premiumInteractions, tr("credits")],
  ];
  return list.filter((r): r is [string, Snap, string] =>
    !!r[1] && r[1].entitlement !== 0 && !(r[2] && data!.copilotPlan === "free" && r[1] === data!.premiumInteractions));
}

// the sphere shows the limit closest to running out
function lowest() {
  const limited = rows().filter(([, s]) => !s.unlimited);
  if (limited.length) return Math.min(...limited.map(([, s]) => s.percentRemaining));
  return rows().length ? 100 : undefined;
}

const tone = (p: number) => (p > 25 ? ["#1b5fd0", "#3b9bff"] : p > 10 ? ["#a86a00", "#ffb020"] : ["#9c1c22", "#ff4d55"]);

function left() {
  const at = Date.parse(data?.resetDateUtc || data?.resetDate || "");
  if (!at) return tr("no reset date");
  const min = Math.max(0, Math.ceil((at - Date.now()) / 60000));
  const d = Math.floor(min / 1440), h = Math.floor(min / 60) % 24;
  const when = new Date(at).toLocaleString("ru", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  return min ? tr("Resets in {0}{1} h {2} min, {3}", { 0: d ? tr("{0}d ", { 0: d }) : "", 1: h, 2: min % 60, 3: when }) : tr("The reset should have happened already");
}

function paintPop() {
  const items = rows().map(([name, s, unit]) => {
    const p = Math.round(s.percentRemaining);
    const total = s.entitlement && s.entitlement > 0 ? s.entitlement : 0;
    const value = s.unlimited ? tr("unlimited") : total
      ? tr("{0} of {1} {2}", { 0: Math.floor(s.quotaRemaining ?? (total * s.percentRemaining) / 100), 1: total, 2: unit }) : tr("{0}% left", { 0: p });
    const bar = el("i", "", el("b"));
    (bar.firstChild as HTMLElement).style.cssText = `width:${s.unlimited ? 100 : p}%;background:${tone(s.unlimited ? 100 : p)[1]}`;
    return el("div", "q-row", el("span", "", name), el("em", "", value), bar);
  });
  const time = checked ? tr("Checked at {0}", { 0: new Date(checked).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) }) : "";
  pop.replaceChildren(
    el("h3", "", data ? tr("Plan: {0}", { 0: data.copilotPlan ?? tr("unknown") }) : tr("Copilot limits")),
    ...items,
    el("p", "", data ? left() : problem),
    el("small", "", [time, data && problem].filter(Boolean).join(". ")),
  );
}

export async function refreshQuota(force = false) {
  if (!force && Date.now() - asked < 30_000) return;
  asked = Date.now();
  try {
    const next = await checkQuota();
    if (next) { data = next; checked = Date.now(); problem = ""; splash = 1; }
    else problem = tr("Copilot is not running");
  } catch (e) {
    const text = String(e);
    if (/not signed in/i.test(text)) { data = undefined; checked = 0; problem = tr("Sign in to GitHub in Copilot settings"); }
    else problem = tr("Could not refresh: {0}", { 0: text });
  }
  draw(performance.now());
  if (!pop.hidden) paintPop();
}

function draw(t: number) {
  const g = canvas.getContext("2d")!;
  const percent = lowest();
  level += ((percent ?? 0) / 100 - level) * (settings.animations ? 0.06 : 1);
  splash *= 0.97;
  const size = canvas.width, mid = size / 2, r = mid - 3;
  g.clearRect(0, 0, size, size);
  g.save();
  g.beginPath(); g.arc(mid, mid, r, 0, Math.PI * 2); g.clip();
  if (percent !== undefined && level > 0.005) {
    // the surface stays inside the sphere even at 100%, otherwise the waves are out of sight
    const top = mid + r - Math.min(level, 0.82) * r * 2;
    const [deep, light] = tone(percent);
    const move = settings.animations ? t / 1000 : 0;
    [[deep, 3.2, 0], [light, -4.4, 2]].forEach(([color, speed, shift], i) => {
      // the surface swells and calms, so the water never looks frozen
      const height = settings.animations ? 4.5 + Math.sin(move * 1.3 + i * 2) * 1.6 + splash * 6 : 2;
      g.fillStyle = color as string;
      g.globalAlpha = i ? 0.8 : 1;
      g.beginPath(); g.moveTo(0, size);
      for (let x = 0; x <= size; x += 2)
        g.lineTo(x, top + Math.sin(x / 9 + move * (speed as number) + (shift as number)) * height + (x - mid) * Math.sin(move * 2.1) * 0.12 + Math.sin(x / 5 - move) * splash * 2);
      g.lineTo(size, size); g.fill();
    });
    g.globalAlpha = 0.55; g.fillStyle = "#fff";
    for (let i = 0; i < 4; i++) {
      const y = size - ((move * (16 + i * 6) + i * 23) % Math.max(1, size - top));
      if (y > top + 6) { g.beginPath(); g.arc(18 + i * 11 + Math.sin(move + i) * 2, y, 1 + (i % 2), 0, Math.PI * 2); g.fill(); }
    }
  }
  g.restore();
  g.strokeStyle = "#fff"; g.lineWidth = 2;
  g.beginPath(); g.arc(mid, mid, r + 1, 0, Math.PI * 2); g.stroke();
  orb.ariaLabel = percent === undefined ? tr("Copilot limit unknown") : tr("Copilot limit: {0}% left", { 0: Math.round(percent) });
}

export function initQuota(open: () => void) {
  orb.id = "r-quota";
  orb.append(canvas);
  pop.hidden = true;
  $("#rail").insertBefore(orb, $("#r-settings"));
  document.body.append(pop);
  let hide = 0;
  const show = () => {
    clearTimeout(hide);
    pop.hidden = false;
    splash = 1;
    paintPop();
    const box = orb.getBoundingClientRect();
    pop.style.left = `${box.right + 10 + pop.offsetWidth > innerWidth ? box.left - pop.offsetWidth - 10 : box.right + 10}px`;
    pop.style.bottom = `${Math.max(8, innerHeight - box.bottom)}px`;
    refreshQuota();
  };
  const later = () => { hide = window.setTimeout(() => { pop.hidden = true; }, 180); };
  orb.onpointerenter = orb.onfocus = show;
  orb.onpointerleave = orb.onblur = later;
  pop.onpointerenter = () => clearTimeout(hide);
  pop.onpointerleave = later;
  orb.onclick = open;

  let last = 0;
  const frame = (t: number) => {
    // about 30 fps, once a second without animations
    if (!document.hidden && t - last > (settings.animations ? 32 : 1000)) { last = t; draw(t); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  addEventListener("nocta:quota", () => refreshQuota(true));
  addEventListener("nocta:copilot", () => { if (copilotState.installed) refreshQuota(); });
  setInterval(() => refreshQuota(true), 5 * 60_000);
  setInterval(() => { if (!pop.hidden) paintPop(); }, 30_000);
}
