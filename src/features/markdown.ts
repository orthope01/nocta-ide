//! Live Markdown preview beside the editor. No HTML injection: everything is built as DOM nodes.
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import * as monaco from "monaco-editor";
import { active, addDocHook, editor, models } from "../files";
import { $, el, say } from "../ui";
import { register, report } from "./registry";

const INLINE = /(`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|~~([\s\S]+?)~~|\*([^*\n]+)\*|!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;

function inline(text: string): Node[] {
  const out: Node[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(document.createTextNode(text.slice(at, m.index)));
    at = m.index + m[0].length;
    if (m[2] !== undefined) out.push(el("code", "", m[2]));
    else if (m[3] !== undefined) out.push(el("strong", "", ...inline(m[3])));
    else if (m[4] !== undefined) out.push(el("s", "", ...inline(m[4])));
    else if (m[5] !== undefined) out.push(el("em", "", ...inline(m[5])));
    else {
      const url = m[7];
      const link = el("a", "", m[6] || url);
      link.title = url;
      // only https addresses open, the IDE window never navigates away
      link.onclick = (e) => {
        e.preventDefault();
        if (/^https:\/\//.test(url)) invoke("open_url", { url }).catch(report(t("Link")));
        else say(t("Only https links are opened"));
      };
      link.href = "#";
      out.push(link);
    }
  }
  out.push(document.createTextNode(text.slice(at)));
  return out;
}

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const BLOCK = /^(\s*(```|~~~)|#{1,6}\s|>|\s*([-*+]|\d+[.)])\s|\s*([-*_])(\s*\4){2,}\s*$)/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

function blocks(lines: string[], depth = 0): HTMLElement[] {
  const out: HTMLElement[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const start = i;
    let node: HTMLElement | undefined;
    const fence = line.match(/^\s*(```|~~~)/)?.[1];
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    const item = line.match(ITEM);
    if (!line.trim()) { i++; continue; }
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) body.push(lines[i]);
      i++;
      node = el("pre", "", el("code", "", body.join("\n")));
    } else if (heading) {
      node = el(`h${heading[1].length}` as "h1", "", ...inline(heading[2]));
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      node = el("hr");
      i++;
    } else if (line.startsWith(">") && depth < 8) {
      const body: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) body.push(lines[i++].replace(/^>\s?/, ""));
      node = el("blockquote", "", ...blocks(body, depth + 1));
    } else if (item && depth < 8) {
      node = el(/\d/.test(item[2]) ? "ol" : "ul");
      const indent = item[1].length;
      while (i < lines.length) {
        const m = lines[i].match(ITEM);
        if (!m || m[1].length !== indent) break;
        const task = m[3].match(/^\[([ xX])\]\s+(.*)$/);
        const li = el("li", "", ...inline(task ? task[2] : m[3]));
        if (task) li.prepend(Object.assign(el("input"), { type: "checkbox", disabled: true, checked: task[1] !== " " }));
        const nested: string[] = [];
        for (i++; i < lines.length && lines[i].search(/\S/) > indent; i++) nested.push(lines[i].slice(indent + 2));
        li.append(...blocks(nested, depth + 1));
        node.append(li);
      }
    } else if (line.includes("|") && /^\s*\|?\s*:?-+/.test(lines[i + 1] ?? "")) {
      const table = el("table", "", el("tr", "", ...cells(line).map((c) => el("th", "", ...inline(c)))));
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) table.append(el("tr", "", ...cells(lines[i]).map((c) => el("td", "", ...inline(c)))));
      node = table;
    } else {
      const body = [lines[i++]];
      while (i < lines.length && lines[i].trim() && !BLOCK.test(lines[i])) body.push(lines[i++]);
      node = el("p", "", ...inline(body.join("\n")));
    }
    if (!depth) node.dataset.line = String(start + 1);
    out.push(node);
  }
  return out;
}

let pane: HTMLElement | undefined;
let timer = 0;
let scroll: monaco.IDisposable | undefined;
const isMarkdown = () => /\.(md|markdown)$/i.test(active);

function render() {
  const model = models().find((m) => m.uri.fsPath.toLowerCase() === active.toLowerCase());
  if (!pane) return;
  pane.hidden = !model || !isMarkdown();
  if (pane.hidden) return;
  const top = pane.scrollTop;
  if (model!.getValueLength() > 500_000) pane.replaceChildren(el("p", "note", t("The file is too large to preview")));
  else pane.replaceChildren(...blocks(model!.getLinesContent()));
  pane.scrollTop = top;
}

const later = () => { clearTimeout(timer); timer = window.setTimeout(render, 200); };

function toggle() {
  if (pane) {
    pane.remove();
    pane = undefined;
    scroll?.dispose();
    return;
  }
  if (!isMarkdown()) return say(t("Open a .md file"));
  pane = el("div", "md-preview");
  $("#panes").append(pane);
  scroll = editor?.onDidScrollChange((e) => {
    if (!e.scrollTopChanged || !pane) return;
    const line = editor!.getVisibleRanges()[0]?.startLineNumber ?? 1;
    const target = [...pane.querySelectorAll<HTMLElement>("[data-line]")].reverse().find((n) => Number(n.dataset.line) <= line);
    if (target) pane.scrollTop = target.offsetTop - pane.offsetTop;
  });
  render();
}

addDocHook({ change: later, focus: later, close: later });
register({ icon: "file", title: t("Markdown preview"), key: "Ctrl+Alt+V", run: toggle });
