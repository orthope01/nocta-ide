import { tm, t } from "./i18n";
export const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;

export const icon = (name: string) =>
  Object.assign(document.createElement("img"), { src: `/icons/${name}.svg`, alt: "" });

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

/** List row: icon, title, muted note. */
export function row(iconName: string, label: string, onclick: () => void, note = "") {
  const b = el("button", "row", icon(iconName), el("span", "", label));
  if (note) b.append(el("span", "dim", note));
  b.onclick = onclick;
  return b;
}

export function iconButton(iconName: string, title: string, onclick: () => void) {
  const b = el("button", "ico", icon(iconName));
  b.title = b.ariaLabel = title;
  b.onclick = onclick;
  return b;
}

export const say = (message: string) => {
  const text = tm(message);
  $("#st-msg").textContent = text;
  $("#st-msg").title = text;
};

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
export const parentDir = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
export const joinPath = (dir: string, name: string) =>
  dir.replace(/[\\/]+$/, "") + (dir.includes("\\") ? "\\" : "/") + name;

export type MenuItem = [icon: string, label: string, action: () => void];

let menu: HTMLElement | undefined;
const closeMenu = () => { menu?.remove(); menu = undefined; };
addEventListener("pointerdown", (e) => { if (menu && !menu.contains(e.target as Node)) closeMenu(); }, true);
addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); }, true);
addEventListener("blur", closeMenu);

export function showMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  menu = el("div", "menu", ...items.map(([i, label, action]) => row(i, label, () => { closeMenu(); action(); })));
  document.body.append(menu);
  menu.style.left = `${Math.min(x, innerWidth - menu.offsetWidth - 6)}px`;
  menu.style.top = `${Math.min(y, innerHeight - menu.offsetHeight - 6)}px`;
}

/** No backdrop: the window sits on top and closes on Esc or an outside click. */
export function overlay(onClose: () => void = () => {}) {
  const box = el("div", "box");
  const veil = el("div", "veil", box);
  const previous = document.activeElement as HTMLElement | null;
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    veil.remove();
    previous?.focus();
    onClose();
  };
  veil.onpointerdown = (e) => { if (e.target === veil) close(); };
  veil.onkeydown = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  document.body.append(veil);
  return { box, close };
}

function dialog(title: string, ok: string, value?: string) {
  return new Promise<string | null>((resolve) => {
    let result: string | null = null;
    const { box, close } = overlay(() => resolve(result));
    const input = value === undefined ? undefined : Object.assign(el("input"), { value, spellcheck: false });
    const accept = () => { result = input?.value ?? ""; close(); };
    const yes = Object.assign(el("button", "", ok), { onclick: accept });
    const no = Object.assign(el("button", "", t("Cancel")), { onclick: close });
    box.append(el("h3", "", title), ...(input ? [input] : []), el("div", "buttons", no, yes));
    if (input) {
      input.onkeydown = (e) => { if (e.key === "Enter") accept(); };
      input.focus();
      input.select();
    } else no.focus();
  });
}

export const askText = (title: string, value = "") => dialog(title, t("Done"), value);
export const confirmBox = async (title: string, ok: string) => (await dialog(title, ok)) !== null;

/** Orders nodes without moving those already in place: the UI does not flicker. */
export function arrange(box: HTMLElement, nodes: Node[]) {
  nodes.forEach((node, i) => {
    if (box.childNodes[i] !== node) box.insertBefore(node, box.childNodes[i] ?? null);
  });
  while (box.childNodes.length > nodes.length) box.lastChild!.remove();
}

export type Keyed = [key: string, signature: string, make: () => Node];
const kept = new WeakMap<HTMLElement, Map<string, { signature: string; node: Node }>>();

/** A node is recreated only when its label changes. */
export function keyed(box: HTMLElement, items: Keyed[]) {
  const old = kept.get(box);
  const next = new Map<string, { signature: string; node: Node }>();
  arrange(box, items.map(([key, signature, make]) => {
    const found = old?.get(key);
    const node = found?.signature === signature ? found.node : make();
    next.set(key, { signature, node });
    return node;
  }));
  kept.set(box, next);
}
