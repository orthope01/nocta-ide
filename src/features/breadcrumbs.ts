//! File path above the editor and tab commands.
import { t } from "../i18n";
import { active, addDocHook, closeDoc, folder, models } from "../files";
import { $, el, say } from "../ui";
import { register } from "./registry";

const bar = el("div", "crumbs");
$("#tabs").after(bar);

function draw() {
  const inside = folder && active.startsWith(folder);
  const path = inside ? active.slice(folder.length) : active;
  bar.replaceChildren(...path.split(/[\\/]/).filter(Boolean).map((part) => el("span", "", part)));
  bar.hidden = !active;
}
// hooks run before tabs are redrawn, so draw on the next tick
const later = () => setTimeout(draw);
addDocHook({ open: later, focus: later, close: later });
$("#tabs").addEventListener("click", later);
draw();

const paths = () => models().filter((m) => m.uri.scheme === "file").map((m) => m.uri.fsPath);
async function closeMany(keep: string) {
  for (const path of paths()) if (path.toLowerCase() !== keep.toLowerCase()) await closeDoc(path);
}
const copy = (text: string) => navigator.clipboard.writeText(text).then(() => say(t("Path copied")), () => say(t("Clipboard is not available")));

register({ icon: "close", title: t("Tabs: close others"), run: () => closeMany(active) });
register({ icon: "close", title: t("Tabs: close all"), run: () => closeMany("") });
register({ icon: "file", title: t("Tabs: copy path"), run: () => active && copy(active) });
