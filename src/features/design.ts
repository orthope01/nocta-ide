//! Interface designer: colors, sizes, layout and animations. Unset values keep the original look.
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import { writeConfig } from "../config";
import { $, el, overlay, say } from "../ui";
import { register, report } from "./registry";

type Field =
  | { key: string; label: string; type: "color"; css: (v: string) => string }
  | { key: string; label: string; type: "range"; min: number; max: number; base: number; css: (v: number) => string }
  | { key: string; label: string; type: "select"; options: [string, string][]; css: (v: string) => string };
type Design = Record<string, string | number>;

const color = (key: string, label: string, selector: string, prop = "background"): Field =>
  ({ key, label, type: "color", css: (v) => `${selector}{${prop}:${v}!important}` });
const range = (key: string, label: string, min: number, max: number, base: number, css: (v: number) => string): Field =>
  ({ key, label, type: "range", min, max, base, css });
const select = (key: string, label: string, options: [string, string][], css: (v: string) => string): Field =>
  ({ key, label, type: "select", options, css });

const KINDS: [string, string][] = [["none", t("No animation")], ["fade", t("Fade in")], ["up", t("From the bottom")], ["down", t("From the top")], ["left", t("From the left")], ["right", t("From the right")], ["scale", t("Zoom in")]];
const anim = (key: string, label: string, selector: string): Field =>
  select(key, label, KINDS, (v) => `@media (prefers-reduced-motion:no-preference){html ${selector}{animation:${v === "none" ? "none" : `d-${v} var(--d-time,160ms) var(--d-ease,ease-out)`}!important}}`);

/** Grid column order when the side panel and activity bar are moved. */
function layout(side: string, rail: string) {
  const order = ["rail", "side", "main"];
  if (side === "right") order.push(...order.splice(1, 1));
  if (rail === "right") order.push(...order.splice(0, 1));
  const width = (hidden: boolean, wide: boolean) => order.map((c) => c === "rail" ? "var(--d-rail,48px)" : c === "main" ? "minmax(0,1fr)" : hidden ? "0" : `var(--side,${wide ? 360 : 260}px)`).join(" ");
  const col = (name: string) => order.indexOf(name) + 1;
  return `html #app{grid-template-columns:${width(false, false)}}html #app.wide-side{grid-template-columns:${width(false, true)}}html #app.no-side{grid-template-columns:${width(true, false)}}
html #rail{grid-column:${col("rail")};grid-row:2/4}html #app aside{grid-column:${col("side")};grid-row:2/4}html #app main,html #app section{grid-column:${col("main")}}html #app main{grid-row:2}html #app section{grid-row:3}
${side === "right" ? "html aside .split-x{display:none}" : ""}`;
}

const SECTIONS: [string, Field[]][] = [
  [t("Colors"), [
    color("cHeader", t("Window header"), "html header"), color("cRail", t("Icon bar"), "html #rail"), color("cSide", t("Sidebar"), "html aside"),
    color("cEditor", t("Editor"), "html #app,html main,html .monaco-editor,html .monaco-editor .margin,html .monaco-editor-background"),
    color("cTabs", t("Tab bar"), "html #tabs"), color("cTab", t("Active tab"), "html .tab.on"),
    color("cTerm", t("Terminal"), "html section,html .xterm .xterm-viewport"), color("cStatus", t("Status bar"), "html footer"),
    color("cPopup", t("Windows and menus"), "html .box,html .menu"), color("cPopupLine", t("Window borders"), "html .box,html .menu,html section", "border-color"),
    color("cText", t("Main text"), "html body", "color"), color("cHead", t("Headings"), "html h2,html h3", "color"),
    color("cDim", t("Muted text"), "html .note,html .group,html .card small", "color"),
    color("cInput", t("Input fields"), "html input,html select,html textarea"), color("cInputLine", t("Field borders"), "html input,html select,html textarea", "border-color"),
    color("cHover", t("Row hover"), "html .row:hover"), color("cSelected", t("Selected row"), "html .row.on"),
    color("cButton", t("Buttons"), "html .wide,html .box .buttons button"), color("cMark", t("Indicators"), "html #rail button::before,html #st-load b"),
    color("cTabLine", t("Tab line"), "html .tab.on", "border-color"),
  ]],
  [t("Sizes"), [
    range("radius", t("Corner radius"), 0, 16, 5, (v) => `html button,html .row,html input,html select,html textarea,html .box,html .menu,html .code{border-radius:${v}px!important}`),
    range("row", t("Row height"), 18, 36, 23, (v) => `html .row{min-height:${v}px!important}`),
    range("header", t("Header height"), 30, 56, 38, (v) => `html #app{grid-template-rows:${v}px minmax(0,1fr) auto 24px}html #home,html .win{height:${v}px}`),
    range("rail", t("Icon bar width"), 36, 72, 48, (v) => `html #app{--d-rail:${v}px}html #rail button{width:${v}px}`),
    range("icon", t("Bar icons"), 16, 30, 22, (v) => `html #rail button img{width:${v}px;height:${v}px}`),
    range("sideWidth", t("Sidebar width"), 180, 600, 260, (v) => `html #app{--side:${v}px!important}`),
    range("popup", t("Palette width"), 400, 900, 560, (v) => `html .veil>.box:not(.design-box):not(.keys-box){width:min(${v}px,92vw)}`),
    range("scroll", t("Scrollbars"), 4, 16, 10, (v) => `html ::-webkit-scrollbar{width:${v}px;height:${v}px}html ::-webkit-scrollbar-thumb{background:#ffffff2e;border-radius:${v}px}`),
  ]],
  [t("Layout"), [
    select("side", t("Sidebar"), [["left", t("From the left")], ["right", t("From the right")]], () => ""),
    select("railSide", t("Icon bar"), [["left", t("From the left")], ["right", t("From the right")]], () => ""),
  ]],
  [t("Animations and transitions"), [
    range("time", t("Duration, ms"), 0, 800, 160, (v) => `:root{--d-time:${v}ms}`),
    select("ease", t("Motion style"), [["ease-out", t("Soft braking")], ["linear", t("Linear")], ["ease-in-out", t("Smooth")], ["cubic-bezier(.34,1.4,.64,1)", t("Springy")]], (v) => `:root{--d-ease:${v}}`),
    anim("aMenu", t("Context menus"), ".menu"), anim("aBox", t("Dialogs and palette"), ".veil>.box:not(.design-box)"), anim("aView", t("Side panels"), ".view"),
    anim("aTab", t("New tabs"), ".tab"), anim("aMsg", t("Chat messages"), ".msg"), anim("aWelcome", t("Start screen"), "#welcome"),
    range("hover", t("Hover transition, ms"), 0, 600, 140, (v) => `html button,html .row,html .tab{transition:opacity ${v}ms,background ${v}ms,color ${v}ms,transform 80ms}`),
    range("press", t("Button press, %"), 90, 100, 97, (v) => `html button:active:enabled{transform:scale(${v / 100})}`),
    range("panel", t("Terminal slide, ms"), 0, 600, 200, (v) => `html #app section{transition:height ${v}ms var(--d-ease,ease)}html .resizing section{transition:none!important}`),
    range("indicator", t("Section indicator, ms"), 0, 600, 200, (v) => `html #rail button::before{transition:transform ${v}ms var(--d-ease,ease)}`),
  ]],
];
const FIELDS = SECTIONS.flatMap(([, f]) => f);
const PRESETS: [string, Design][] = [
  [t("Original"), {}],
  [t("Pure black"), { cHeader: "#000000", cRail: "#000000", cSide: "#000000", cEditor: "#000000", cTabs: "#000000", cTerm: "#000000", cStatus: "#000000", cPopup: "#000000", cText: "#ffffff", cInput: "#000000" }],
  [t("Lively"), { time: 260, ease: "cubic-bezier(.34,1.4,.64,1)", aMenu: "scale", aBox: "down", aView: "left", aTab: "up" }],
  [t("No motion"), { time: 0, hover: 0, press: 100, panel: 0, indicator: 0, aMenu: "none", aBox: "none", aView: "none", aTab: "none", aMsg: "none", aWelcome: "none" }],
];
const FRAMES = `@keyframes d-fade{from{opacity:0}}@keyframes d-up{from{opacity:0;transform:translateY(10px)}}@keyframes d-down{from{opacity:0;transform:translateY(-10px)}}@keyframes d-left{from{opacity:0;transform:translateX(-14px)}}@keyframes d-right{from{opacity:0;transform:translateX(14px)}}@keyframes d-scale{from{opacity:0;transform:scale(.94)}}`;

/** Accepts only known fields and values: foreign JSON cannot inject its own CSS. */
function sanitize(raw: unknown): Design {
  const out: Design = {};
  if (!raw || typeof raw !== "object") return out;
  for (const field of FIELDS) {
    const v = (raw as Record<string, unknown>)[field.key];
    if (field.type === "color" && typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) out[field.key] = v;
    if (field.type === "range" && typeof v === "number" && Number.isFinite(v)) out[field.key] = Math.min(field.max, Math.max(field.min, v));
    if (field.type === "select" && typeof v === "string" && field.options.some(([o]) => o === v)) out[field.key] = v;
  }
  return out;
}

let design: Design = {};
let timer = 0;
const style = document.head.appendChild(document.createElement("style"));

function apply() {
  const rules = FIELDS.filter((f) => f.key in design).map((f) => (f.css as (v: any) => string)(design[f.key]));
  if (design.side || design.railSide) rules.push(layout(String(design.side ?? "left"), String(design.railSide ?? "left")));
  style.textContent = FRAMES + rules.join("\n");
  // the editor and terminal recalculate their sizes
  requestAnimationFrame(() => dispatchEvent(new Event("resize")));
}

function change(next: Design) {
  design = next;
  apply();
  clearTimeout(timer);
  timer = window.setTimeout(() => writeConfig("design.json", JSON.stringify(design, null, 2)).catch(report("design.json")), 300);
}

function open() {
  const { box } = overlay();
  box.classList.add("design-box");
  const body = el("div", "design-body");
  const json = Object.assign(el("textarea", "tall"), { ariaLabel: t("Your theme as JSON") });
  const button = (title: string, run: () => void) => Object.assign(el("button", "wide", title), { onclick: run });
  const set = (key: string, value: string | number | undefined) => {
    const next = { ...design };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    change(next);
  };
  const control = (f: Field) => {
    let input: HTMLInputElement | HTMLSelectElement;
    if (f.type === "select") {
      input = el("select", "", new Option(t("As is"), ""), ...f.options.map(([v, t]) => new Option(t, v)));
    } else {
      input = Object.assign(el("input"), { type: f.type });
      if (f.type === "range") Object.assign(input, { min: String(f.min), max: String(f.max) });
    }
    input.value = String(design[f.key] ?? (f.type === "range" ? f.base : f.type === "color" ? currentColor(f.css("x")) : ""));
    input.oninput = () => { set(f.key, f.type === "range" ? Number(input.value) : input.value); reset.disabled = !(f.key in design); };
    const reset = Object.assign(el("button", "ico", "↺"), { title: t("Restore original"), disabled: !(f.key in design), onclick: (e: Event) => { e.preventDefault(); set(f.key, undefined); render(); } });
    return el("label", "", el("span", "", f.label), input, reset);
  };
  const render = () => {
    const top = body.scrollTop;
    body.replaceChildren(
      el("div", "pair", ...PRESETS.map(([name, preset]) => button(name, () => { change({ ...preset }); render(); }))),
      ...SECTIONS.map(([title, fields], i) => {
        const node = el("details", "", el("summary", "", title), ...fields.map(control));
        node.open = opened.has(i);
        node.ontoggle = () => { if (node.open) opened.add(i); else opened.delete(i); };
        return node;
      }),
      json,
      el("div", "pair", button(t("Show JSON"), () => { json.value = JSON.stringify(design, null, 2); }), button(t("Apply JSON"), () => {
        try {
          change(sanitize(JSON.parse(json.value)));
          render();
        } catch { say(t("This is not JSON")); }
      })),
    );
    body.scrollTop = top;
  };
  const opened = new Set([0]);
  box.append(el("h3", "", t("Interface designer")), body);
  render();
}

invoke<string | null>("config_read", { name: "design.json" })
  .then((text) => { if (text) { design = sanitize(JSON.parse(text)); apply(); } })
  .catch(report("design.json"));

$("#v-settings").append(Object.assign(el("button", "wide", t("Interface designer")), { onclick: open }));
register({ icon: "settings", title: t("Interface designer"), key: "Ctrl+Alt+U", run: open });


// current element color, so the swatch is not black for every field
function currentColor(rule: string) {
  const [, selector, prop] = rule.match(/^([^{]+)\{([\w-]+):/) ?? [];
  const found = selector?.split(",").map((s) => document.querySelector(s)).find(Boolean);
  for (let node = found ?? null; node; node = node.parentElement) {
    const [r, g, b, a = 1] = getComputedStyle(node).getPropertyValue(prop).match(/[\d.]+/g)?.map(Number) ?? [];
    if (b !== undefined && a >= 0.9) return "#" + [r, g, b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");
  }
  return "#000000";
}
