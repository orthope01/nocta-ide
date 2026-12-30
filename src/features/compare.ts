//! Compare the current file with disk, clipboard or another project file.
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import * as monaco from "monaco-editor";
import { editor, folder } from "../files";
import { picker } from "../palette";
import { baseName, el, joinPath, overlay, parentDir, say } from "../ui";
import { register, report } from "./registry";

const readText = async (path: string) => new TextDecoder("utf-8", { fatal: true }).decode(await invoke<ArrayBuffer>("read_file", { path }));

function show(title: string, otherText: string) {
  const model = editor?.getModel();
  if (!model) return say(t("Open a text file"));
  const other = monaco.editor.createModel(otherText, model.getLanguageId());
  let diff: monaco.editor.IStandaloneDiffEditor | undefined;
  const { box } = overlay(() => { diff?.dispose(); other.dispose(); });
  box.style.width = "92vw";
  const host = el("div");
  host.style.height = "74vh";
  box.append(el("h3", "", `${title} ↔ ${baseName(model.uri.fsPath)}`), host);
  diff = monaco.editor.createDiffEditor(host, { automaticLayout: true, originalEditable: false });
  diff.setModel({ original: other, modified: model });
}

async function withFile() {
  if (!folder) return say(t("Open a folder first"));
  const root = folder;
  const files = await invoke<string[]>("list_files", { root });
  picker(t("Compare with file"), (q) => files.filter((f) => f.toLowerCase().includes(q)).slice(0, 60)
    .map((f) => ({ icon: "file", title: baseName(f), note: parentDir(f), run: () => readText(joinPath(root, f)).then((t) => show(f, t)).catch(report(t("Comparison"))) })));
}

register({ icon: "split", title: t("Compare with version on disk"), run: async () => {
  const model = editor?.getModel();
  if (model) show(t("On disk"), await readText(model.uri.fsPath));
} });
register({ icon: "split", title: t("Compare with clipboard"), run: async () => show(t("Clipboard"), await navigator.clipboard.readText()) });
register({ icon: "split", title: t("Compare with another file"), run: withFile });
