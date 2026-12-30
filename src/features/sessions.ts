//! Sessions: named sets of open files.
import { t } from "../i18n";
import { folder, models, openFile } from "../files";
import { picker } from "../palette";
import { baseName, say } from "../ui";
import { register } from "./registry";

type Session = { name: string; files: string[] };
const KEY = "nocta-sessions";

const load = (): Session[] => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; }
};
const store = (list: Session[]) => {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 30))); } catch { say(t("Could not save the session")); }
};

function saveSession() {
  const files = models().filter((m) => m.uri.scheme === "file").map((m) => m.uri.fsPath);
  if (!files.length) return say(t("No open files"));
  const base = folder ? baseName(folder) : t("No folder");
  picker(t("Session name, Enter to save"), (q) => {
    const name = q || base;
    return [{ icon: "save", title: name, note: t("files: {count}", { count: files.length }), run: () => {
      store([{ name, files }, ...load().filter((s) => s.name !== name)]);
      say(t("Session \"{name}\" saved", { name }));
    } }];
  });
}

function choose(placeholder: string, run: (s: Session) => unknown) {
  if (!load().length) return say(t("No saved sessions"));
  picker(placeholder, (q) => load().filter((s) => s.name.toLowerCase().includes(q))
    .map((s) => ({ icon: "file", title: s.name, note: t("files: {count}", { count: s.files.length }), run: () => run(s) })));
}

register({ icon: "save", title: t("Session: save tabs"), run: saveSession });
register({ icon: "folder-open", title: t("Session: open"), run: () => choose(t("Open session"), async (s) => {
  for (const path of s.files) await openFile(path);
}) });
register({ icon: "close", title: t("Session: delete"), run: () => choose(t("Delete session"), (s) => store(load().filter((x) => x.name !== s.name))) });
