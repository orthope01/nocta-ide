//! File outline (Ctrl+Alt+O): functions, classes and types with jump to line.
import { t } from "../i18n";
import { active, models, openFile } from "../files";
import { picker } from "../palette";
import { say } from "../ui";
import { register } from "./registry";

type Symbol = { name: string; kind: string; line: number; column: number };

// line-based parsing: works without a language server, may miss complex declarations
const RULES: [RegExp, RegExp][] = [
  [/\.(ts|tsx|js|jsx|mjs)$/, /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function|class|interface|type|enum|const|let)\s+([\w$]+)/],
  [/\.rs$/, /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|struct|enum|trait|impl|mod|const)\s+(\w+)/],
  [/\.py$/, /^\s*(?:async\s+)?(def|class)\s+(\w+)/],
  [/\.go$/, /^(func|type)\s+(?:\([^)]*\)\s*)?(\w+)/],
  [/\.md$/, /^(#{1,6})\s+(.+)/],
];

export function symbols(path: string, text: string): Symbol[] {
  const rule = RULES.find(([ext]) => ext.test(path.toLowerCase()))?.[1];
  if (!rule) return [];
  return text.split("\n").flatMap((source, i) => {
    const m = rule.exec(source);
    return m ? [{ kind: m[1], name: m[2].trim(), line: i + 1, column: source.indexOf(m[2]) + 1 }] : [];
  });
}

function show() {
  const path = active;
  const model = models().find((m) => m.uri.fsPath.toLowerCase() === path.toLowerCase());
  if (!model) return say(t("Open a code file first"));
  const found = symbols(path, model.getValue());
  if (!found.length) return say(t("No declarations found in this file"));
  picker(t("Function, class or type name"), (q) =>
    found.filter((s) => s.name.toLowerCase().includes(q)).map((s) => ({
      icon: "file", title: s.name, note: `${s.kind} · ${s.line}`,
      run: () => openFile(path, { line: s.line, column: s.column, length: s.name.length }),
    })));
}

register({ icon: "search", title: t("File outline"), key: "Ctrl+Alt+O", run: show });
