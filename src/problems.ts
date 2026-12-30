import { t } from "./i18n";
//! Errors and warnings of open files: a counter at the bottom and a list.
import * as monaco from "monaco-editor";
import { openFile } from "./files";
import { $, baseName, overlay, row } from "./ui";

const serious = () =>
  monaco.editor.getModelMarkers({})
    .filter((m) => m.severity >= monaco.MarkerSeverity.Warning)
    .sort((a, b) => b.severity - a.severity);

export function showProblems() {
  const { box, close } = overlay();
  const list = document.createElement("ul");
  const title = document.createElement("h3");
  const query = Object.assign(document.createElement("input"), { ariaLabel: t("Filter by text or file"), spellcheck: false });
  const kinds = [["all", t("All")], ["error", t("Errors")], ["warning", t("Warnings")]] as const;
  let kind: (typeof kinds)[number][0] = "all";

  const draw = () => {
    const q = query.value.trim().toLowerCase();
    const found = serious().filter((m) => {
      const error = m.severity === monaco.MarkerSeverity.Error;
      if (kind !== "all" && error !== (kind === "error")) return false;
      return `${m.message} ${m.resource.fsPath}`.toLowerCase().includes(q);
    });
    list.replaceChildren(...found.slice(0, 300).map((m) => {
      const icon = m.severity === monaco.MarkerSeverity.Error ? "error" : "warning";
      return row(icon, m.message.split("\n")[0], () => {
        close();
        openFile(m.resource.fsPath, { line: m.startLineNumber, column: m.startColumn, length: 0 });
      }, `${baseName(m.resource.fsPath)}:${m.startLineNumber}`);
    }));
    title.textContent = t("Problems: {0}", { 0: found.length });
  };

  const tabs = document.createElement("div");
  tabs.className = "pair";
  for (const [id, label] of kinds) {
    const button = Object.assign(document.createElement("button"), { className: "wide", textContent: label });
    button.onclick = () => { kind = id; draw(); };
    tabs.append(button);
  }
  query.oninput = draw;
  box.append(title, tabs, query, list);
  draw();
  query.focus();
}

export function initProblems() {
  const button = $("#st-problems");
  const update = () => {
    const found = serious();
    const errors = found.filter((m) => m.severity === monaco.MarkerSeverity.Error).length;
    button.textContent = t("Errors {0} · warnings {1}", { 0: errors, 1: found.length - errors });
  };
  button.onclick = showProblems;
  monaco.editor.onDidChangeMarkers(update);
  update();
}
