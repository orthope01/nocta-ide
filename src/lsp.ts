import { t } from "./i18n";
import { listen } from "@tauri-apps/api/event";
import * as monaco from "monaco-editor";
import { addDocHook, active, editor, folder, models, openFile } from "./files";
import { picker } from "./palette";
import { Rpc } from "./rpc";
import { baseName, parentDir, say } from "./ui";

// TypeScript, JavaScript, JSON, CSS and HTML are handled by the editor itself
const SERVERS: Record<string, string> = { rust: "rust", python: "python", c: "cpp", cpp: "cpp", go: "go" };
type Server = { rpc: Rpc; ready: Promise<any> };
const running = new Map<string, Server>();
const versions = new Map<string, number>();

const key = (uri: monaco.Uri) => uri.fsPath.toLowerCase();
const findModel = (uri: string) => {
  const wanted = key(monaco.Uri.parse(uri));
  return models().find((m) => key(m.uri) === wanted);
};
export const toRange = (r: any) =>
  new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
export const toPosition = (p: monaco.IPosition) => ({ line: p.lineNumber - 1, character: p.column - 1 });
const fromRange = (r: monaco.IRange) => ({
  start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
  end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
});
/** Edits go from the end to the start, so they are applied one by one. */
export const toChanges = (e: monaco.editor.IModelContentChangedEvent) =>
  e.changes.map((c) => ({ range: fromRange(c.range), text: c.text }));

async function applyWorkspaceEdit(edit: any) {
  const files: [string, any[]][] = edit?.documentChanges
    ? edit.documentChanges.filter((c: any) => c.textDocument).map((c: any) => [c.textDocument.uri, c.edits])
    : Object.entries(edit?.changes ?? {});
  const back = active;
  for (const [uri, edits] of files) {
    if (!findModel(uri)) await openFile(monaco.Uri.parse(uri).fsPath);
    findModel(uri)?.pushEditOperations([], edits.map((e) => ({ range: toRange(e.range), text: e.newText })), () => null);
  }
  if (back) await openFile(back);
  say(t("Files changed: {0}. Save them (Ctrl+Shift+S).", { 0: files.length }));
}

function marker(d: any): monaco.editor.IMarkerData {
  const severity = [8, 8, 4, 2, 1][d.severity ?? 1];
  return { ...toRange(d.range), message: d.message, severity, source: d.source };
}

function launch(language: string) {
  const name = SERVERS[language];
  if (!name) return;
  const found = running.get(name);
  if (found) return found;
  const root = folder || (active ? parentDir(active) : "");
  if (!root) return;
  const rpc = new Rpc(`lsp-${name}`);
  rpc.on("textDocument/publishDiagnostics", ({ uri, diagnostics }) => {
    const model = findModel(uri);
    if (model) monaco.editor.setModelMarkers(model, name, diagnostics.map(marker));
  });
  rpc.on("workspace/configuration", ({ items }) => items.map(() => null));
  rpc.on("client/registerCapability", () => null);
  rpc.on("client/unregisterCapability", () => null);
  rpc.on("window/workDoneProgress/create", () => null);
  rpc.on("workspace/applyEdit", async ({ edit }) => { await applyWorkspaceEdit(edit); return { applied: true }; });
  rpc.on("window/showMessage", ({ message }) => say(message));
  const rootUri = monaco.Uri.file(root).toString();
  const ready = rpc.start(name, root).then(async () => {
    const result = await rpc.request("initialize", {
      processId: rpc.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: baseName(root) }],
      capabilities: {
        workspace: { workspaceFolders: true, configuration: true, applyEdit: true, workspaceEdit: { documentChanges: true } },
        textDocument: {
          synchronization: { didSave: true },
          completion: { completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"] } },
          hover: { contentFormat: ["markdown", "plaintext"] },
          publishDiagnostics: {},
          definition: {}, references: {}, rename: {}, signatureHelp: {}, formatting: {},
        },
      },
    });
    rpc.notify("initialized", {});
    say(t("Language server started: {0}", { 0: name }));
    return result.capabilities;
  });
  const server = { rpc, ready };
  running.set(name, server);
  rpc.onExit = () => { running.delete(name); say(t("Language server {0} exited", { 0: name })); };
  ready.catch((e) => {
    say(String(e).includes("not-installed") ? t("No server for {0}: open “Packages and languages”", { 0: language }) : `${name}: ${e}`);
  });
  return server;
}

async function open(model: monaco.editor.ITextModel) {
  const server = launch(model.getLanguageId());
  if (!server) return;
  await server.ready.catch(() => null);
  if (model.isDisposed()) return;
  versions.set(model.uri.toString(), model.getVersionId());
  server.rpc.notify("textDocument/didOpen", {
    textDocument: { uri: model.uri.toString(), languageId: model.getLanguageId(), version: model.getVersionId(), text: model.getValue() },
  });
}

/** Server for a document that is already open in it. */
function serving(model: monaco.editor.ITextModel) {
  return versions.has(model.uri.toString()) ? running.get(SERVERS[model.getLanguageId()]) : undefined;
}

async function ask(model: monaco.editor.ITextModel, method: string, params: object, token?: monaco.CancellationToken) {
  const server = serving(model);
  if (!server) return null;
  try {
    return await server.rpc.request(method, { textDocument: { uri: model.uri.toString() }, ...params }, token);
  } catch {
    return null;
  }
}

const markdown = (c: any): monaco.IMarkdownString[] =>
  !c ? [] : Array.isArray(c) ? c.flatMap(markdown)
    : typeof c === "string" ? [{ value: c }]
    : c.language ? [{ value: "```" + c.language + "\n" + c.value + "\n```" }]
    : [{ value: c.value }];

// kind numbers differ between the protocol and the editor
const KINDS = ["Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface", "Module", "Property",
  "Unit", "Value", "Enum", "Keyword", "Snippet", "Color", "File", "Reference", "Folder", "EnumMember", "Constant",
  "Struct", "Event", "Operator", "TypeParameter"] as const;

const locations = (result: any) =>
  (Array.isArray(result) ? result : result ? [result] : []).map((l: any) => ({
    uri: monaco.Uri.parse(l.uri ?? l.targetUri),
    range: toRange(l.range ?? l.targetSelectionRange),
  }));

function register(language: string) {
  const L = monaco.languages;
  L.registerCompletionItemProvider(language, {
    triggerCharacters: [".", ":", ">"],
    async provideCompletionItems(model, position, _context, token) {
      const result: any = await ask(model, "textDocument/completion", { position: toPosition(position) }, token);
      const word = model.getWordUntilPosition(position);
      const fallback = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
      const items: any[] = Array.isArray(result) ? result : result?.items ?? [];
      return {
        incomplete: !!result?.isIncomplete,
        suggestions: items.map((i) => ({
          label: i.label,
          kind: L.CompletionItemKind[KINDS[(i.kind ?? 1) - 1]],
          detail: i.detail,
          documentation: markdown(i.documentation)[0],
          sortText: i.sortText,
          filterText: i.filterText,
          insertText: i.textEdit?.newText ?? i.insertText ?? i.label,
          insertTextRules: i.insertTextFormat === 2 ? L.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
          range: i.textEdit ? toRange(i.textEdit.range ?? i.textEdit.replace) : fallback,
          additionalTextEdits: i.additionalTextEdits?.map((e: any) => ({ range: toRange(e.range), text: e.newText })),
        })),
      };
    },
  });
  L.registerHoverProvider(language, {
    async provideHover(model, position, token) {
      const result: any = await ask(model, "textDocument/hover", { position: toPosition(position) }, token);
      return result ? { contents: markdown(result.contents), range: result.range && toRange(result.range) } : null;
    },
  });
  L.registerDefinitionProvider(language, {
    async provideDefinition(model, position, token) {
      return locations(await ask(model, "textDocument/definition", { position: toPosition(position) }, token));
    },
  });
  L.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: ["(", ","],
    async provideSignatureHelp(model, position, token) {
      const r: any = await ask(model, "textDocument/signatureHelp", { position: toPosition(position) }, token);
      if (!r?.signatures?.length) return null;
      return {
        value: {
          activeSignature: r.activeSignature ?? 0,
          activeParameter: r.activeParameter ?? 0,
          signatures: r.signatures.map((s: any) => ({ label: s.label, parameters: s.parameters ?? [] })),
        },
        dispose() {},
      };
    },
  });
  L.registerRenameProvider(language, {
    async provideRenameEdits(model, position, newName) {
      const edit = await ask(model, "textDocument/rename", { position: toPosition(position), newName });
      if (!edit) return { edits: [], rejectReason: t("The server could not rename") };
      await applyWorkspaceEdit(edit);
      return { edits: [] };
    },
  });
  L.registerDocumentFormattingEditProvider(language, {
    async provideDocumentFormattingEdits(model, options, token) {
      const edits: any = await ask(model, "textDocument/formatting", { options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } }, token);
      return (edits ?? []).map((e: any) => ({ range: toRange(e.range), text: e.newText }));
    },
  });
}

export async function findReferences() {
  const model = editor?.getModel();
  const position = editor?.getPosition();
  if (!active || !model || !position || !serving(model)) return say(t("There is no language server for this file"));
  const found = locations(await ask(model, "textDocument/references", { position: toPosition(position), context: { includeDeclaration: true } }));
  picker(t("References"), (q) =>
    found.filter((l) => l.uri.fsPath.toLowerCase().includes(q)).slice(0, 200).map((l) => ({
      icon: "link",
      title: `${baseName(l.uri.fsPath)}:${l.range.startLineNumber}`,
      note: parentDir(l.uri.fsPath),
      run: () => openFile(l.uri.fsPath, { line: l.range.startLineNumber, column: l.range.startColumn, length: l.range.endColumn - l.range.startColumn }),
    })));
}

export function stopServers() {
  for (const { rpc } of running.values()) rpc.stop();
  running.clear();
  versions.clear();
}

export function restartServers() {
  stopServers();
  monaco.editor.removeAllMarkers("rust");
  for (const name of new Set(Object.values(SERVERS))) monaco.editor.removeAllMarkers(name);
  models().forEach(open);
}

export function initLsp() {
  Object.keys(SERVERS).forEach(register);
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, where) {
      const at = where && ("startLineNumber" in where
        ? { line: where.startLineNumber, column: where.startColumn, length: 0 }
        : { line: where.lineNumber, column: where.column, length: 0 });
      openFile(resource.fsPath, at);
      return true;
    },
  });
  addDocHook({
    open,
    change(model, e) {
      const server = serving(model);
      if (!server) return;
      server.ready.then((caps) => {
        const sync = typeof caps.textDocumentSync === "number" ? caps.textDocumentSync : caps.textDocumentSync?.change;
        server.rpc.notify("textDocument/didChange", {
          textDocument: { uri: model.uri.toString(), version: e.versionId },
          contentChanges: sync === 2 ? toChanges(e) : [{ text: model.getValue() }],
        });
      }).catch(() => {});
    },
    save(model) {
      serving(model)?.rpc.notify("textDocument/didSave", { textDocument: { uri: model.uri.toString() } });
    },
    close(model) {
      serving(model)?.rpc.notify("textDocument/didClose", { textDocument: { uri: model.uri.toString() } });
      versions.delete(model.uri.toString());
    },
  });
  addEventListener("nocta:folder", restartServers);
  listen("boot-done", restartServers);
}
