import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as monaco from "monaco-editor";
import { addDocHook, folder, models } from "./files";
import { toChanges, toPosition, toRange } from "./lsp";
import { Rpc } from "./rpc";
import { settings } from "./settings";
import { $, askText, confirmBox, parentDir, say } from "./ui";

let rpc: Rpc | undefined;
let starting: Promise<boolean> | undefined;
const opened = new Set<string>();
// during sign-in the IDE opens the page itself to avoid two tabs
let signingIn = false;
export const copilotState = { installed: true, message: t("Copilot is not running"), user: "" };

function changed(message: string) {
  copilotState.message = message;
  $("#st-copilot").textContent = message.startsWith("Copilot") ? message : `Copilot: ${message}`;
  dispatchEvent(new Event("nocta:copilot"));
}

export const openUrl = (url: string) => invoke("open_url", { url }).catch((e) => say(String(e)));

function didOpen(model: monaco.editor.ITextModel) {
  const uri = model.uri.toString();
  if (!rpc || opened.has(uri)) return;
  opened.add(uri);
  rpc.notify("textDocument/didOpen", { textDocument: { uri, languageId: model.getLanguageId(), version: model.getVersionId(), text: model.getValue() } });
}

/** Starts the server once; false if it is not installed or failed to start. */
export function startCopilot() {
  return (starting ??= (async () => {
    const server = new Rpc("copilot");
    server.on("didChangeStatus", ({ message, kind, busy }) => {
      changed(message || (busy ? t("thinking…") : kind === "Normal" ? t("ready") : kind));
    });
    server.on("window/showDocument", async ({ uri }) => { if (!signingIn) await openUrl(uri); return { success: true }; });
    // limit-reached and plan messages arrive here
    server.on("window/showMessageRequest", async ({ message, actions }) => {
      say(message);
      const first = actions?.[0];
      return first && (await confirmBox(message, first.title)) ? first : null;
    });
    server.on("copilot/quotaChange", () => dispatchEvent(new Event("nocta:quota")));
    server.on("copilot/quotaWarning", ({ message }) => { say(message); dispatchEvent(new Event("nocta:quota")); });
    server.on("window/logMessage", () => {});
    server.on("workspace/configuration", ({ items }) => items.map(() => null));
    server.on("client/registerCapability", () => null);
    server.on("window/workDoneProgress/create", () => null);
    server.onExit = () => { rpc = undefined; starting = undefined; opened.clear(); changed(t("stopped")); };
    try {
      const root = folder || (models()[0] ? parentDir(models()[0].uri.fsPath) : ".");
      await server.start("copilot", root);
      await server.request("initialize", {
        processId: server.pid,
        workspaceFolders: folder ? [{ uri: monaco.Uri.file(folder).toString(), name: "project" }] : [],
        capabilities: { workspace: { workspaceFolders: true }, window: { showDocument: { support: true } } },
        initializationOptions: {
          editorInfo: { name: "Nocta IDE", version: "0.1.0" },
          editorPluginInfo: { name: "Nocta Copilot", version: "0.1.0" },
        },
      });
      server.notify("initialized", {});
      server.notify("workspace/didChangeConfiguration", { settings: { telemetry: { telemetryLevel: "off" } } });
      rpc = server;
      copilotState.installed = true;
      opened.clear();
      models().forEach(didOpen);
      // the server may never send a status: the "downloading" label must not stick
      if ([t("starting…"), t("downloading…"), t("Copilot is not running")].includes(copilotState.message)) changed(t("started"));
      return true;
    } catch (e) {
      server.stop();
      starting = undefined;
      copilotState.installed = !String(e).includes("not-installed");
      changed(copilotState.installed ? t("failed to start: {0}", { 0: e }) : t("not installed"));
      return false;
    }
  })());
}

/** Remaining limits; undefined until the server runs. */
export const checkQuota = async () => rpc?.request("checkQuota", {});

/** Stops the server, for example before updating its file. */
export function stopCopilot() {
  rpc?.stop();
  rpc = undefined;
  starting = undefined;
  opened.clear();
}

export async function installCopilot() {
  stopCopilot();
  changed(t("downloading…"));
  try {
    await invoke("install_tool", { name: "copilot" });
    copilotState.installed = true;
    changed(t("starting…"));
    await startCopilot();
  } catch (e) {
    changed(t("installation failed: {0}", { 0: e }));
  }
}

export async function signIn() {
  if (signingIn) return;
  signingIn = true;
  try {
    if (!(await startCopilot())) {
      if (copilotState.installed) return say(copilotState.message);
      say(t("Downloading Copilot first…"));
      await installCopilot();
    }
    if (!rpc) return say(`Copilot: ${copilotState.message}`);
    const r = await rpc.request("signIn", {});
    if (!r?.userCode) {
      copilotState.user = r?.user ?? "";
      return changed(copilotState.user ? t("signed in ({0})", { 0: copilotState.user }) : t("already signed in"));
    }
    await navigator.clipboard.writeText(r.userCode).catch(() => {});
    if ((await askText(t("Code copied. Press Done: GitHub opens, paste the code there"), r.userCode)) === null) return;
    await openUrl(r.verificationUri ?? "https://github.com/login/device");
    changed(t("waiting for confirmation in the browser…"));
    const done = await rpc.request("workspace/executeCommand", r.command);
    if (done?.user) copilotState.user = done.user;
    changed(copilotState.user ? t("signed in ({0})", { 0: copilotState.user }) : t("signed in"));
  } catch (e) {
    changed(t("sign-in failed: {0}", { 0: e }));
  } finally {
    signingIn = false;
  }
}

export async function signOut() {
  if (!rpc) return;
  await rpc.request("signOut", {}).catch((e) => say(String(e)));
  copilotState.user = "";
  changed(t("signed out"));
}

type Item = monaco.languages.InlineCompletion & { lsp: any };

export function initCopilot() {
  addDocHook({
    open: didOpen,
    change(model, e) {
      if (!opened.has(model.uri.toString())) return;
      rpc?.notify("textDocument/didChange", { textDocument: { uri: model.uri.toString(), version: e.versionId }, contentChanges: toChanges(e) });
    },
    focus(model) {
      rpc?.notify("textDocument/didFocus", { textDocument: { uri: model.uri.toString() } });
    },
    close(model) {
      if (opened.delete(model.uri.toString())) rpc?.notify("textDocument/didClose", { textDocument: { uri: model.uri.toString() } });
    },
  });

  monaco.editor.registerCommand("nocta.copilot.accept", (_accessor, command) => {
    if (command) rpc?.request("workspace/executeCommand", command).catch(console.error);
  });

  monaco.languages.registerInlineCompletionsProvider("*", {
    async provideInlineCompletions(model, position, context, token) {
      const none = { items: [] as Item[] };
      if (!settings.copilot || !rpc || !opened.has(model.uri.toString())) return none;
      await new Promise((r) => setTimeout(r, 150));
      if (token.isCancellationRequested || !rpc) return none;
      const { tabSize, insertSpaces } = model.getOptions();
      try {
        const result = await rpc.request("textDocument/inlineCompletion", {
          textDocument: { uri: model.uri.toString(), version: model.getVersionId() },
          position: toPosition(position),
          context: { triggerKind: context.triggerKind === monaco.languages.InlineCompletionTriggerKind.Explicit ? 1 : 2 },
          formattingOptions: { tabSize, insertSpaces },
        }, token);
        return {
          items: (result?.items ?? []).map((i: any): Item => ({
            insertText: i.insertText,
            range: i.range && toRange(i.range),
            command: { id: "nocta.copilot.accept", title: "", arguments: [i.command] },
            lsp: i,
          })),
        };
      } catch {
        return none;
      }
    },
    handleItemDidShow(_all, item) {
      rpc?.notify("textDocument/didShowCompletion", { item: (item as Item).lsp });
    },
    freeInlineCompletions() {},
  });

  addEventListener("nocta:folder", () => {
    rpc?.stop();
    rpc = undefined;
    starting = undefined;
    opened.clear();
    startCopilot();
  });
  // once tools finish downloading, Copilot starts without restarting the IDE
  listen("boot-done", () => { startCopilot(); });
  startCopilot();
}
