import { t, locale } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { parse } from "jsonc-parser";
import * as monaco from "monaco-editor";
import { loadWASM, OnigScanner, OnigString } from "vscode-oniguruma";
import onigUrl from "vscode-oniguruma/release/onig.wasm?url";
import { INITIAL, parseRawGrammar, Registry, type StateStack } from "vscode-textmate";
import { models } from "./files";
import { $, confirmBox, el, iconButton, keyed, say } from "./ui";

type Installed = { id: string; manifest: any; nls: Record<string, string> | null };
type Theme = { key: string; label: string; ext: string; path: string; base: monaco.editor.BuiltinTheme };

const grammars = new Map<string, { ext: string; path: string }>();
const themes: Theme[] = [];
const snippets = new Set<string>();
let installed: Installed[] = [];

const read = (id: string, path: string) => invoke<string>("ext_read", { id, path });
const join = (base: string, rel: string) => {
  const out = base.split("/").slice(0, -1);
  for (const part of rel.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
};
const clean = (p: string) => p.replace(/^\.\//, "");

let registry: Registry | undefined;
function textmate() {
  return (registry ??= new Registry({
    onigLib: fetch(onigUrl).then((r) => r.arrayBuffer()).then(loadWASM).then(() => ({
      createOnigScanner: (patterns: string[]) => new OnigScanner(patterns),
      createOnigString: (s: string) => new OnigString(s),
    })),
    loadGrammar: async (scope) => {
      const g = grammars.get(scope);
      return g ? parseRawGrammar(await read(g.ext, g.path), g.path) : null;
    },
  }));
}

function addGrammar(language: string, scope: string) {
  monaco.languages.registerTokensProviderFactory(language, {
    async create() {
      const grammar = await textmate().loadGrammar(scope);
      if (!grammar) throw new Error(t("no grammar {0}", { 0: scope }));
      return {
        getInitialState: () => INITIAL,
        tokenize(line: string, state: monaco.languages.IState) {
          // very long lines are not tokenized so the editor does not freeze
          if (line.length > 5000) return { tokens: [{ startIndex: 0, scopes: "" }], endState: state };
          const result = grammar.tokenizeLine(line, state as StateStack, 50);
          return { tokens: result.tokens.map((t) => ({ startIndex: t.startIndex, scopes: t.scopes[t.scopes.length - 1] })), endState: result.ruleStack };
        },
      };
    },
  });
}

async function configure(ext: string, language: string, path: string) {
  const c = parse(await read(ext, path));
  const pairs = (list: any[] | undefined) => list?.map((p) => (Array.isArray(p) ? { open: p[0], close: p[1] } : p));
  const regex = (v: any) => {
    try { return v ? new RegExp(typeof v === "string" ? v : v.pattern, v.flags) : undefined; } catch { return undefined; }
  };
  const indent = c.indentationRules;
  const increase = regex(indent?.increaseIndentPattern);
  const decrease = regex(indent?.decreaseIndentPattern);
  const word = regex(c.wordPattern);
  monaco.languages.setLanguageConfiguration(language, {
    comments: c.comments && { lineComment: c.comments.lineComment?.comment ?? c.comments.lineComment, blockComment: c.comments.blockComment },
    brackets: c.brackets,
    autoClosingPairs: pairs(c.autoClosingPairs),
    surroundingPairs: pairs(c.surroundingPairs),
    ...(word && { wordPattern: word }),
    ...(increase && decrease && { indentationRules: { increaseIndentPattern: increase, decreaseIndentPattern: decrease } }),
  });
}

async function addSnippets(ext: string, language: string, path: string) {
  if (snippets.has(`${ext}:${path}:${language}`)) return;
  snippets.add(`${ext}:${path}:${language}`);
  const list = Object.entries<any>(parse(await read(ext, path)) ?? {}).flatMap(([name, s]) =>
    [s.prefix].flat().filter(Boolean).map((prefix: string) => ({ name, prefix, body: [s.body].flat().join("\n"), description: s.description })));
  monaco.languages.registerCompletionItemProvider(language, {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
      return {
        suggestions: list.map((s) => ({
          label: s.prefix,
          detail: s.name,
          documentation: s.description,
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: s.body,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range,
        })),
      };
    },
  });
}

const hex = (c: unknown) => {
  if (typeof c !== "string" || !/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(c)) return undefined;
  return c.length < 6 ? "#" + [...c.slice(1)].map((x) => x + x).join("") : c;
};

async function themeData(ext: string, path: string, depth = 0): Promise<{ colors: any; tokens: any[] }> {
  const json = parse(await read(ext, path));
  const parent = json.include && depth < 4 ? await themeData(ext, join(path, json.include), depth + 1) : { colors: {}, tokens: [] };
  if (typeof json.tokenColors === "string") throw new Error(t("tmTheme themes are not supported"));
  return { colors: { ...parent.colors, ...json.colors }, tokens: [...parent.tokens, ...(json.tokenColors ?? json.settings ?? [])] };
}

export async function applyTheme(key: string) {
  const theme = themes.find((t) => t.key === key);
  try {
    if (!theme) monaco.editor.setTheme("nocta");
    else {
      const data = await themeData(theme.ext, theme.path);
      const colors: Record<string, string> = {};
      for (const [name, value] of Object.entries(data.colors)) {
        const color = hex(value);
        if (color) colors[name] = color;
      }
      const rules: monaco.editor.ITokenThemeRule[] = [];
      for (const { scope, settings } of data.tokens) {
        const scopes: string[] = scope === undefined ? [""] : [scope].flat().flatMap((s: string) => s.split(","));
        for (const s of scopes) {
          rules.push({
            token: s.trim().split(/\s+/).pop() ?? "",
            foreground: hex(settings?.foreground)?.slice(1),
            background: hex(settings?.background)?.slice(1),
            fontStyle: settings?.fontStyle,
          });
        }
      }
      monaco.editor.defineTheme(theme.key, { base: theme.base, inherit: true, rules, colors });
      monaco.editor.setTheme(theme.key);
    }
    try { localStorage.setItem("nocta.theme", key); } catch { /* theme lasts until exit */ }
  } catch (e) {
    say(t("The theme was not applied: {0}", { 0: e }));
  }
}

async function contribute({ id, manifest, nls }: Installed) {
  const c = manifest.contributes ?? {};
  const text = (s: string) => (s?.startsWith("%") ? nls?.[s.slice(1, -1)] ?? s : s);
  const known = new Set(monaco.languages.getLanguages().map((l) => l.id));
  for (const lang of c.languages ?? []) {
    monaco.languages.register({ id: lang.id, extensions: lang.extensions, filenames: lang.filenames, aliases: lang.aliases });
    known.add(lang.id);
    if (lang.configuration) await configure(id, lang.id, clean(lang.configuration));
  }
  for (const g of c.grammars ?? []) {
    grammars.set(g.scopeName, { ext: id, path: clean(g.path) });
    if (g.language) addGrammar(g.language, g.scopeName);
  }
  for (const s of c.snippets ?? []) if (s.language) await addSnippets(id, s.language, clean(s.path));
  for (const t of c.themes ?? []) {
    const label = text(t.label ?? t.id ?? id);
    const key = `ext-${id}-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (!themes.some((x) => x.key === key)) {
      themes.push({ key, label, ext: id, path: clean(t.path), base: t.uiTheme === "vs" ? "vs" : t.uiTheme === "hc-black" ? "hc-black" : "vs-dark" });
    }
  }
}

// already connected ones are not reconnected: otherwise the editor repaints and flickers
const contributed = new Set<string>();
async function load() {
  installed = await invoke<Installed[]>("ext_list");
  for (const extension of installed) {
    const key = `${extension.id}@${extension.manifest.version}`;
    if (contributed.has(key)) continue;
    contributed.add(key);
    await contribute(extension).catch((e) => say(`${extension.id}: ${e}`));
  }
  // open files get the new language by file extension
  for (const model of models()) {
    const path = model.uri.fsPath.toLowerCase();
    const lang = monaco.languages.getLanguages().find((l) =>
      l.extensions?.some((x) => path.endsWith(x.toLowerCase())) || l.filenames?.some((f) => path.endsWith(`\\${f.toLowerCase()}`)));
    if (lang && lang.id !== model.getLanguageId()) monaco.editor.setModelLanguage(model, lang.id);
  }
}

const has = (id: string) => installed.some((x) => x.id.toLowerCase() === id.toLowerCase());

/** Fetches what extensions declare as required, including dependencies of dependencies. */
async function addDependencies() {
  const tried = new Set<string>();
  const failed: string[] = [];
  for (;;) {
    const wanted = installed
      .flatMap((x) => [...(x.manifest.extensionDependencies ?? []), ...(x.manifest.extensionPack ?? [])] as string[])
      // vscode.* are built into Visual Studio Code and do not exist separately
      .filter((id) => !id.startsWith("vscode.") && !has(id) && !tried.has(id.toLowerCase()));
    if (!wanted.length) return failed;
    for (const id of wanted) {
      if (tried.has(id.toLowerCase()) || tried.size >= 60) continue;
      tried.add(id.toLowerCase());
      say(t("Downloading dependency {0}…", { 0: id }));
      try {
        const info = await invoke<any>("ext_info", { id });
        await invoke("ext_install", { url: info.files.download });
      } catch (e) {
        console.error(e);
        failed.push(id);
      }
    }
    await load();
    if (tried.size >= 60) return failed;
  }
}

function card(title: string, note: string, ...actions: Node[]) {
  return el("div", "card", el("div", "", el("b", "", title), el("small", "", note)), ...actions);
}

const themeSelect = el("select");
function renderInstalled() {
  const options = [["nocta", "Nocta"], ...themes.map((t) => [t.key, t.label])];
  keyed($("#ext-installed"), [
    ["theme", "", () => {
      themeSelect.onchange = () => applyTheme(themeSelect.value);
      return el("label", "", t("Editor theme"), themeSelect);
    }],
    ["count", String(installed.length), () => el("div", "group", t("Installed: {0}", { 0: installed.length }))],
    ...installed.map((x): [string, string, () => Node] => [x.id, String(x.manifest.version), () => {
      const code = x.manifest.main || x.manifest.browser;
      return card(x.id, t("{0}{1}", { 0: x.manifest.version ?? "", 1: code ? t(" · extension code does not run") : "" }),
        iconButton("trash", t("Remove"), async () => {
          if (!(await confirmBox(t("Remove {0}?", { 0: x.id }), t("Remove")))) return;
          await invoke("ext_remove", { id: x.id }).catch((e) => say(String(e)));
          for (let i = themes.length; i--; ) if (themes[i].ext === x.id) themes.splice(i, 1);
          contributed.delete(`${x.id}@${x.manifest.version}`);
          await applyTheme("nocta");
          installed = installed.filter((y) => y !== x);
          renderInstalled();
          say(t("Its languages and snippets turn off after a restart"));
        }));
    }]),
  ]);
  if (themeSelect.length !== options.length || [...themeSelect.options].some((o, i) => o.value !== options[i][0])) {
    themeSelect.replaceChildren(...options.map(([key, label]) => new Option(label, key)));
  }
  try { themeSelect.value = localStorage.getItem("nocta.theme") || "nocta"; } catch { themeSelect.value = "nocta"; }
}

async function install(job: () => Promise<unknown>, name: string) {
  say(t("Installing {0}…", { 0: name }));
  try {
    await job();
    await load();
    const failed = await addDependencies();
    renderInstalled();
    say(failed.length ? t("Installed: {0}. Missing dependencies: {1}", { 0: name, 1: failed.join(", ") }) : t("Installed: {0}", { 0: name }));
    return true;
  } catch (e) {
    say(t("Not installed: {0}", { 0: e }));
    return false;
  }
}

let request = 0;
let shown = false;

function found(x: any) {
  const name = `${x.namespace}.${x.name}`;
  const have = installed.some((i) => i.id.toLowerCase() === name.toLowerCase());
  const action = iconButton(have ? "check" : "download", have ? t("Installed, click to update") : t("Install"),
    async () => {
      // only this button's icon changes, the list is not redrawn
      action.disabled = true;
      if (await install(() => invoke("ext_install", { url: x.files.download }), name)) {
        action.querySelector("img")!.src = "/icons/check.svg";
        action.title = t("Installed, click to update");
      }
      action.disabled = false;
    });
  const item = card(x.displayName ?? name, t("{0} · {1} downloads. {2}", { 0: x.namespace, 1: Number(x.downloadCount ?? 0).toLocaleString(locale), 2: x.description ?? "" }), action);
  item.title = x.description ?? name;
  if (x.files?.icon) {
    const img = Object.assign(el("img", "logo"), { src: x.files.icon, alt: "", loading: "lazy" });
    img.onerror = () => { img.src = "/icons/extensions.svg"; };
    item.prepend(img);
  }
  return item;
}

async function search(offset = 0) {
  const query = $<HTMLInputElement>("#ext-q").value.trim();
  const category = $<HTMLSelectElement>("#ext-cat").value;
  const id = ++request;
  const box = $("#ext-found");
  // the old list stays on screen until the new one arrives
  if (!box.childElementCount) box.replaceChildren(el("p", "note", t("Downloading from Open VSX…")));
  try {
    const result = await invoke<any>("ext_search", { query, category, offset });
    if (id !== request) return;
    const list: any[] = result.extensions ?? [];
    if (!offset) box.replaceChildren(el("div", "group", query ? t("Found") : t("Popular")));
    box.append(...list.map(found));
    if (!offset && !list.length) box.append(el("p", "note", t("Nothing found")));
    if (offset + list.length < (result.totalSize ?? 0) && list.length) {
      const more = el("button", "wide", t("Show more"));
      more.onclick = () => { more.remove(); search(offset + list.length); };
      box.append(more);
    }
    shown = true;
  } catch (e) {
    if (id === request) box.replaceChildren(el("p", "note", t("Open VSX is not responding: {0}", { 0: e })));
  }
}

/** Popular entries load when the panel is first opened. */
export function showCatalog() {
  if (!shown) search();
}

export async function installVsix() {
  const path = await open({ filters: [{ name: "VSIX", extensions: ["vsix"] }] });
  if (path) await install(() => invoke("ext_install_file", { path }), path);
}

export async function initExtensions() {
  let timer = 0;
  $("#ext-q").oninput = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => search(), 350);
  };
  $<HTMLSelectElement>("#ext-cat").onchange = () => search();
  $("#ext-tools").append(iconButton("folder-open", t("Install from a .vsix file"), installVsix));
  try {
    await load();
    renderInstalled();
    await applyTheme(localStorage.getItem("nocta.theme") || "nocta");
  } catch (e) {
    say(t("Extensions did not load: {0}", { 0: e }));
  }
}
