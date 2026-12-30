import { t } from "./i18n";
//! Debugging: breakpoints, stepping, stack, variables, expression evaluation.
import * as monaco from "monaco-editor";
import { Dap } from "./dap";
import { active, folder, openFile, save } from "./files";
import { runInTerminal } from "./terminal";
import { $, baseName, el, parentDir, say } from "./ui";

const KEY = "nocta.breakpoints";
type Points = Record<string, number[]>;
const points: Points = (() => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Points; } catch { return {}; }
})();

let session: Dap | undefined;
let thread = 0;
let frameId: number | undefined;
let paused = false;
let current: { path: string; line: number } | undefined;
const painted = new Map<monaco.editor.ICodeEditor, monaco.editor.IEditorDecorationsCollection>();

const pathOf = (e: monaco.editor.ICodeEditor) => e.getModel()?.uri.fsPath ?? "";
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const keyOf = (path: string) => Object.keys(points).find((p) => same(p, path)) ?? path;
const log = (text: string) => {
  const out = $("#dbg-out");
  out.textContent = ((out.textContent ?? "") + text).slice(-20000);
  out.scrollTop = out.scrollHeight;
};
const fail = (e: unknown) => { say(t("Debug: {0}", { 0: e instanceof Error ? e.message : e })); log(`${e}\n`); };

function paint() {
  for (const [editor, marks] of painted) {
    const path = pathOf(editor);
    const list: monaco.editor.IModelDeltaDecoration[] = (points[keyOf(path)] ?? []).map((line) =>
      ({ range: new monaco.Range(line, 1, line, 1), options: { lineNumberClassName: "dbg-point", stickiness: 1 } }));
    if (current && same(current.path, path)) {
      list.push({ range: new monaco.Range(current.line, 1, current.line, 1), options: { isWholeLine: true, className: "dbg-line" } });
    }
    marks.set(list);
  }
}

async function sendPoints(path: string) {
  await session?.request("setBreakpoints", { source: { path, name: baseName(path) }, breakpoints: (points[path] ?? []).map((line) => ({ line })) });
}

function toggle(path: string, line: number) {
  if (!path) return;
  const key = keyOf(path);
  const set = new Set(points[key]);
  if (!set.delete(line)) set.add(line);
  points[key] = [...set].sort((a, b) => a - b);
  try { localStorage.setItem(KEY, JSON.stringify(points)); } catch { /* breakpoints last until restart */ }
  sendPoints(key).catch(fail);
  if (!points[key].length) delete points[key];
  paint();
}

/** Variables expand on click: large structures are not loaded up front. */
function variable(name: string, value: string, reference: number): HTMLElement {
  if (!reference) return el("div", "dbg-var", `${name}: ${value}`);
  const node = el("details", "dbg-var", el("summary", "", `${name}: ${value}`));
  node.ontoggle = async () => {
    if (!node.open || node.childElementCount > 1) return;
    try {
      const { variables } = await session!.request("variables", { variablesReference: reference });
      node.append(...variables.slice(0, 500).map((v: any) => variable(v.name, v.value, v.variablesReference)));
    } catch (e) { fail(e); }
  };
  return node;
}

async function selectFrame(frame: any) {
  frameId = frame.id;
  if (frame.source?.path) {
    current = { path: frame.source.path, line: frame.line };
    await openFile(current.path, { line: frame.line, column: 1, length: 0 });
    paint();
  }
  const { scopes } = await session!.request("scopes", { frameId });
  $("#dbg-vars").replaceChildren(...scopes.map((s: any) => variable(s.name, "", s.variablesReference)));
}

async function onStopped(body: any) {
  paused = true;
  thread = body.threadId ?? thread;
  const { stackFrames } = await session!.request("stackTrace", { threadId: thread, levels: 100 });
  $("#dbg-stack").replaceChildren(...stackFrames.map((f: any) => {
    const b = el("button", "row", `${f.name} — ${f.source?.name ?? "?"}:${f.line}`);
    b.onclick = () => selectFrame(f).catch(fail);
    return b;
  }));
  say(t("Stopped: {0}", { 0: body.description ?? body.reason }));
  if (stackFrames[0]) await selectFrame(stackFrames[0]);
}

function resume() {
  paused = false;
  current = undefined;
  frameId = undefined;
  $("#dbg-stack").replaceChildren();
  $("#dbg-vars").replaceChildren();
  paint();
}

async function stop() {
  const old = session;
  session = undefined;
  resume();
  await old?.stop();
}

async function start() {
  if (!active) return say(t("Open a .py, .c or .cpp file"));
  const program = active;
  const ext = program.slice(program.lastIndexOf(".") + 1).toLowerCase();
  const python = ext === "py";
  if (!python && !["c", "cpp", "cc", "cxx"].includes(ext)) return say(t("Debugging .{0} is not supported yet", { 0: ext }));
  await save(program);
  await stop();
  $("#dbg-out").textContent = "";
  const cwd = folder || parentDir(program);
  let initialized = () => {};
  const ready = new Promise<void>((resolve) => { initialized = resolve; });
  const dap: Dap = new Dap((name, body) => {
    if (session !== dap) return;
    if (name === "initialized") initialized();
    else if (name === "output" && body.category !== "telemetry") log(body.output);
    else if (name === "stopped") onStopped(body).catch(fail);
    else if (name === "continued") resume();
    else if (name === "terminated" || name === "closed") { log(t("\nDebugging finished.\n")); stop().catch(fail); }
  });
  session = dap;
  try {
    await dap.start(python ? "dap-python" : "dap-lldb", cwd);
    const caps = await dap.request("initialize", { clientID: "nocta", adapterID: python ? "python" : "lldb", linesStartAt1: true, columnsStartAt1: true, pathFormat: "path" });
    const launched = dap.request("launch", python
      ? { program, cwd, console: "internalConsole", justMyCode: true }
      : { program: program.replace(/\.\w+$/, ".exe"), cwd }, 60000);
    // a launch error arrives before the initialized event: wait for whichever comes first
    await Promise.race([ready, launched.then(() => ready)]);
    for (const path of Object.keys(points)) await sendPoints(path);
    const filters = (caps.exceptionBreakpointFilters ?? []).filter((f: any) => f.default).map((f: any) => f.filter);
    await dap.request("setExceptionBreakpoints", { filters });
    if (caps.supportsConfigurationDoneRequest) await dap.request("configurationDone");
    await launched;
  } catch (e) {
    fail(e);
    log(python ? t("The debugpy package is required: python -m pip install debugpy\n") : t("Press Build first.\n"));
    await stop();
  }
}

async function step(command: string) {
  if (!session || !paused) return;
  const dap = session;
  resume();
  await dap.request(command, { threadId: thread });
}

async function pause() {
  if (!session || paused) return;
  const { threads } = await session.request("threads");
  if (threads[0]) await session.request("pause", { threadId: threads[0].id });
}

async function build() {
  if (!/\.(c|cpp|cc|cxx)$/i.test(active)) return say(t("Only C and C++ can be built"));
  await save(active);
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const compiler = /\.c$/i.test(active) ? "clang" : "clang++";
  await runInTerminal(`${compiler} -g -O0 ${q(active)} -o ${q(active.replace(/\.\w+$/, ".exe"))}`);
}

export function initDebug() {
  const go = () => (session && paused ? step("continue") : start());
  const actions: [string, string, () => Promise<unknown>][] = [
    [t("Start / continue"), "F6", go], [t("Pause"), "", pause], [t("Step over"), "F10", () => step("next")],
    [t("Step into"), "F11", () => step("stepIn")], [t("Step out"), "Shift+F11", () => step("stepOut")],
    [t("Stop"), "Shift+F6", stop], [t("Build C/C++"), "", build],
  ];
  $("#dbg-actions").append(...actions.map(([title, key, run]) => {
    const b = el("button", "wide", title);
    b.title = key;
    b.onclick = () => { run().catch(fail); };
    return b;
  }));
  $<HTMLInputElement>("#dbg-eval").onkeydown = async (e) => {
    const input = e.target as HTMLInputElement;
    if (e.key !== "Enter" || !input.value || !session) return;
    try {
      const r = await session.request("evaluate", { expression: input.value, frameId, context: "repl" });
      $("#dbg-watch").prepend(variable(input.value, r.result, r.variablesReference));
      input.value = "";
    } catch (err) { fail(err); }
  };
  monaco.editor.onDidCreateEditor((created) => {
    const editor = created as monaco.editor.ICodeEditor;
    // the collection is created after the editor is constructed
    queueMicrotask(() => {
      painted.set(editor, editor.createDecorationsCollection());
      editor.onDidChangeModel(paint);
      editor.onDidDispose(() => painted.delete(editor));
      editor.onMouseDown((e) => {
        if (e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS && e.target.position) toggle(pathOf(editor), e.target.position.lineNumber);
      });
      paint();
    });
  });
  addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("section")) return;
    const run = ({
      F6: e.shiftKey ? stop : go,
      F9: async () => { const at = [...painted.keys()].find((x) => x.hasTextFocus()); if (at?.getPosition()) toggle(pathOf(at), at.getPosition()!.lineNumber); },
      F10: () => step("next"),
      F11: () => step(e.shiftKey ? "stepOut" : "stepIn"),
    } as Record<string, () => Promise<unknown>>)[e.code];
    if (!run) return;
    e.preventDefault();
    run().catch(fail);
  }, true);
}
