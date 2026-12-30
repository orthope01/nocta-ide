import { t } from "./i18n";
//! Resizing panels with the mouse. Double-click a border to restore the original size.
import { $, el } from "./ui";

type Edge = { name: string; host: string; className: string; initial: number; min: number; max: () => number; size: (e: PointerEvent) => number };

const EDGES: Edge[] = [
  { name: "--side", host: "aside", className: "split split-x", initial: 260, min: 180, max: () => innerWidth * 0.6, size: (e) => e.clientX - $("#rail").offsetWidth },
  { name: "--term", host: "section", className: "split split-y", initial: 220, min: 90, max: () => innerHeight * 0.75, size: (e) => innerHeight - $("footer").offsetHeight - e.clientY },
];

export function initLayout() {
  const app = $("#app");
  for (const edge of EDGES) {
    const apply = (value: number) => {
      const size = Math.round(Math.min(edge.max(), Math.max(edge.min, value)));
      app.style.setProperty(edge.name, `${size}px`);
      return size;
    };
    const store = (size: number) => {
      saved = size;
      try { localStorage.setItem(`nocta${edge.name}`, String(size)); } catch { /* size lasts until exit */ }
    };
    let saved = 0;
    try { saved = Number(localStorage.getItem(`nocta${edge.name}`)); } catch { /* original size */ }
    if (saved) apply(saved);

    const handle = el("div", edge.className);
    handle.title = t("Drag to resize");
    handle.onpointerdown = (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      handle.setPointerCapture(down.pointerId);
      app.classList.add("resizing");
      let size = 0;
      handle.onpointermove = (e) => { size = apply(edge.size(e)); };
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
        app.classList.remove("resizing");
        // a plain click without movement changes nothing
        if (size) store(size);
      };
    };
    handle.ondblclick = () => {
      app.style.removeProperty(edge.name);
      saved = 0;
      try { localStorage.removeItem(`nocta${edge.name}`); } catch { /* nothing to delete */ }
    };
    $(edge.host).append(handle);
  }
}
