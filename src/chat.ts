import { t, locale } from "./i18n";
import * as monaco from "monaco-editor";
import { copilotState, installCopilot, openUrl, signIn, signOut } from "./copilot";
import { active, editor, folder } from "./files";
import "./copilot.css";
import { initQuota, refreshQuota } from "./quota";
import { Rpc } from "./rpc";
import { setSetting, settings } from "./settings";
import { $, el, icon, iconButton, overlay, row, say } from "./ui";

let rpc: Rpc | undefined;
let session = "";
let busy = false;
let answer: { box: HTMLElement; text: string } | undefined;

function message(kind: string, text = "") {
  const box = el("div", `msg ${kind}`, text);
  $("#chat-log").append(box);
  box.scrollIntoView({ block: "end" });
  return box;
}

// code blocks get buttons; all text is inserted as plain text only
function paint(box: HTMLElement, text: string) {
  box.replaceChildren(...text.split("```").map((part, i) => {
    if (i % 2 === 0) return el("span", "", part);
    const code = part.replace(/^[^\n]*\n/, "");
    const tools = el("div", "tools",
      iconButton("copy", t("Copy"), () => navigator.clipboard.writeText(code).then(() => say(t("Copied")))),
      iconButton("paste", t("Insert into editor"), () => {
        const selection = editor?.getSelection();
        if (!active || !selection) return say(t("Open a file to insert into"));
        editor!.executeEdits("copilot", [{ range: selection, text: code }]);
      }));
    return el("div", "code", tools, el("pre", "", code));
  }));
  box.scrollIntoView({ block: "end" });
}

const KINDS: Record<string, string> = { read: "file", edit: "rename", delete: "trash", move: "goto", search: "search", execute: "terminal", think: "clock", fetch: "globe" };
const STATES: Record<string, string> = { pending: t("waiting"), in_progress: t("running"), completed: t("done"), failed: t("error") };
const acts = new Map<string, any>();

// a tool card is created once and updated by toolCallId
function tool(update: any) {
  const old = acts.get(update.toolCallId);
  const data = { ...old?.data, ...Object.fromEntries(Object.entries(update).filter(([, v]) => v != null)) };
  const box: HTMLDetailsElement = old?.box ?? el("details", "");
  const status: string = data.status ?? "pending";
  const kind: string = KINDS[data.kind] ? data.kind : "other";
  box.className = `act ${kind} ${status === "pending" || status === "in_progress" ? "run" : status}`;
  const detail = (data.content ?? []).map((c: any) => c.type === "diff"
    ? `${c.path}\n${c.newText}` : c.content?.text ?? "").join("\n").trim()
    || (data.locations ?? []).map((l: any) => l.path).join("\n");
  box.replaceChildren(
    el("summary", "", icon(KINDS[kind] ?? "command"), el("span", "", data.title ?? t("Tool")), el("em", "", STATES[status] ?? status)),
    ...(detail ? [el("pre", "", detail.slice(0, 4000))] : []),
  );
  if (!old) { $("#chat-log").append(box); box.scrollIntoView({ block: "end" }); }
  acts.set(update.toolCallId, { box, data });
}

let thought: HTMLElement | undefined;
let plan: HTMLElement | undefined;
const wave = el("div", "wave", el("i"), el("i"), el("i"), el("i"));
wave.title = t("Copilot is working");

function permission({ toolCall, options }: any) {
  return new Promise((resolve) => {
    let picked: string | undefined;
    const { box, close } = overlay(() =>
      resolve({ outcome: picked ? { outcome: "selected", optionId: picked } : { outcome: "cancelled" } }));
    const detail = toolCall?.rawInput ? JSON.stringify(toolCall.rawInput, null, 2).slice(0, 4000) : "";
    box.append(el("h3", "", toolCall?.title ?? t("Copilot asks for permission")), el("pre", "", detail),
      ...options.map((o: any) => row(o.kind?.startsWith("allow") ? "check" : "close", o.name, () => { picked = o.optionId; close(); })));
  });
}

async function connect() {
  if (rpc && session) return rpc;
  rpc?.stop();
  const agent = new Rpc("copilot-acp");
  agent.on("session/update", ({ update }) => {
    const kind = update.sessionUpdate;
    if (kind === "agent_message_chunk" && update.content?.type === "text") {
      answer ??= { box: message("agent"), text: "" };
      answer.text += update.content.text;
      paint(answer.box, answer.text);
    } else if (kind === "agent_thought_chunk" && update.content?.type === "text") {
      if (!thought) {
        const box = el("details", "act", el("summary", "", icon("clock"), el("span", "", t("Reasoning"))), el("pre"));
        $("#chat-log").append(box);
        thought = box.querySelector("pre")!;
      }
      thought.append(update.content.text);
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      tool(update);
      answer = undefined;
      thought = undefined;
    } else if (kind === "plan") {
      plan ??= $("#chat-log").appendChild(el("div", "act"));
      plan.replaceChildren(...update.entries.map((e: any) =>
        el("div", "", `${e.status === "completed" ? "✓" : e.status === "in_progress" ? "▸" : "○"} ${e.content}`)));
    } else if (kind === "usage_update") {
      $("#chat-context").textContent = t("Conversation context: {0} of {1} tokens", { 0: update.used.toLocaleString(locale), 1: update.size.toLocaleString(locale) });
    }
    if (busy) $("#chat-log").append(wave);
  });
  agent.on("session/request_permission", permission);
  agent.onExit = () => { rpc = undefined; session = ""; };
  await agent.start("copilot-acp", folder);
  await agent.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "nocta-ide", version: "0.1.0" },
  });
  session = (await agent.request("session/new", { cwd: folder, mcpServers: [] })).sessionId;
  rpc = agent;
  return agent;
}

async function submit() {
  const input = $<HTMLTextAreaElement>("#chat-input");
  const text = input.value.trim();
  if (!text || busy) return;
  if (!folder) return say(t("Open a folder first: chat works inside a project"));
  busy = true;
  input.value = "";
  message("user", text);
  answer = thought = plan = undefined;
  $("#chat-log").append(wave);
  wave.scrollIntoView({ block: "end" });
  const prompt = [{ type: "text", text }];
  const model = editor?.getModel();
  if ($<HTMLInputElement>("#chat-attach").checked && active && model) {
    const selection = editor!.getSelection()!;
    const part = selection.isEmpty() ? model.getValue() : model.getValueInRange(selection);
    prompt.push({ type: "text", text: t("File {0}:\n```\n{1}\n```", { 0: monaco.Uri.file(active).fsPath, 1: part.slice(0, 60_000) }) });
  }
  $("#chat-stop").hidden = false;
  try {
    const agent = await connect();
    const result = await agent.request("session/prompt", { sessionId: session, prompt });
    if (result?.stopReason && result.stopReason !== "end_turn") message("tool", t("Stopped: {0}", { 0: result.stopReason }));
  } catch (e) {
    const text = String(e);
    message("tool", text.includes("not-installed") ? t("Copilot is not installed") : text);
  } finally {
    busy = false;
    wave.remove();
    // unfinished cards must not spin forever
    for (const card of $("#chat-log").querySelectorAll(".act.run")) card.classList.remove("run");
    refreshQuota(true);
    $("#chat-stop").hidden = true;
  }
}

function reset() {
  rpc?.stop();
  rpc = undefined;
  session = "";
  answer = thought = plan = undefined;
  acts.clear();
  $("#chat-context").textContent = "";
  $("#chat-log").replaceChildren();
}

function check(label: string, value: boolean, change: (on: boolean) => void) {
  const input = Object.assign(el("input"), { type: "checkbox", checked: value });
  input.onchange = () => change(input.checked);
  return el("label", "", label, input);
}

function toggleSettings(show = $("#chat-settings").hidden) {
  $("#chat-settings").hidden = !show;
  $("#chat-main").hidden = show;
  if (show) renderAccount();
}

export function renderAccount() {
  const button = (label: string, onclick: () => void) => {
    const b = el("button", "wide", label);
    b.onclick = onclick;
    return b;
  };
  $("#chat-account").replaceChildren(
    el("p", "note", copilotState.message),
    ...(!copilotState.installed
      ? [button(t("Install Copilot"), installCopilot)]
      : [el("div", "pair", button(t("Sign in to GitHub"), signIn), button(t("Sign out"), signOut))]),
    check(t("Inline suggestions"), settings.copilot, (on) => setSetting("copilot", on)),
    button(t("Refresh limits"), () => refreshQuota(true)),
    button(t("Limits and plan on GitHub"), () => openUrl("https://github.com/settings/copilot")),
  );
}

export function initChat() {
  $("#chat-tools").append(
    iconButton("plus", t("New conversation"), () => { reset(); toggleSettings(false); }),
    iconButton("settings", t("Copilot settings"), () => toggleSettings()),
  );
  initQuota(() => { if ($("#v-chat").hidden) $("#r-chat").click(); });
  $("#chat-send").onclick = submit;
  $("#chat-stop").onclick = () => rpc?.notify("session/cancel", { sessionId: session });
  $("#chat-input").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };
  addEventListener("nocta:copilot", renderAccount);
  addEventListener("nocta:folder", reset);
  renderAccount();
}
