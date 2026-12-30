//! Custom snippets: snippets.json in VS Code format, suggestions in any language.
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import * as monaco from "monaco-editor";
import { writeConfig } from "../config";
import { addDocHook, editor, openFile } from "../files";
import { el, joinPath, overlay, say } from "../ui";
import { register, report } from "./registry";

type Snippet = { prefix: string; body: string | string[]; scope?: string; description?: string };
let snippets: Record<string, Snippet> = {};

function parse(text: string) {
  const raw = JSON.parse(text) as Record<string, Snippet>;
  return Object.fromEntries(Object.entries(raw).filter(([, s]) => typeof s?.prefix === "string" && (typeof s.body === "string" || Array.isArray(s.body))));
}

async function load() {
  const text = await invoke<string | null>("config_read", { name: "snippets.json" });
  snippets = text ? parse(text) : {};
}

monaco.languages.registerCompletionItemProvider("*", {
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
    const language = model.getLanguageId();
    return { suggestions: Object.entries(snippets)
      .filter(([, s]) => !s.scope || s.scope.split(",").map((x) => x.trim()).includes(language))
      .map(([name, s]) => ({
        label: s.prefix, detail: name, documentation: s.description, range,
        kind: monaco.languages.CompletionItemKind.Snippet,
        insertText: Array.isArray(s.body) ? s.body.join("\n") : s.body,
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      })) };
  },
});

async function edit() {
  if (!(await invoke<string | null>("config_read", { name: "snippets.json" }))) {
    await writeConfig("snippets.json", JSON.stringify({ [t("Log to console")]: { prefix: "clog", body: "console.log($1);$0", scope: "javascript,typescript" } }, null, 2));
  }
  await openFile(joinPath(await invoke<string>("config_dir"), "snippets.json"));
}

function fromSelection() {
  const model = editor?.getModel();
  const selection = editor?.getSelection();
  if (!model || !selection || selection.isEmpty()) return say(t("Select the code to turn into a snippet"));
  // $ and \ in code must not become placeholders
  const body = model.getValueInRange(selection, monaco.editor.EndOfLinePreference.LF).replace(/[\\$]/g, "\\$&").split("\n");
  const scope = model.getLanguageId();
  const { box, close } = overlay();
  const input = Object.assign(el("input"), { ariaLabel: t("Prefix, then Enter") });
  input.onkeydown = async (e) => {
    const prefix = input.value.trim();
    if (e.key !== "Enter" || !prefix) return;
    try {
      await load(); // a file with errors is not overwritten: load throws
      snippets[prefix] = { prefix, body, scope };
      await writeConfig("snippets.json", JSON.stringify(snippets, null, 2));
      close();
      say(t("Snippet {prefix} saved", { prefix }));
    } catch (err) { report("snippets.json")(err); }
  };
  box.append(el("h3", "", t("New snippet")), input);
  input.focus();
}

addDocHook({ save: (model) => { if (/[\\/]snippets\.json$/i.test(model.uri.fsPath)) load().catch(report("snippets.json")); } });
load().catch(report("snippets.json"));
register({ icon: "file", title: t("Snippets: edit"), run: edit });
register({ icon: "file-plus", title: t("Snippet from selection"), run: fromSelection });
