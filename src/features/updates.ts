// Checks GitHub Releases for a newer version, then downloads and runs the installer.
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import { models } from "../files";
import { REPO, VERSION } from "../repo";
import { picker } from "../palette";
import { say } from "../ui";
import { confirmBox } from "../ui";
import { register } from "./registry";

const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;

async function install() {
  // the installer closes the app, so unsaved work must be saved first
  if (models().length && !(await confirmBox(t("Save your files before updating. Continue?"), t("Done")))) return;
  say(t("Downloading the update…"));
  try { await invoke("install_update", { repo: REPO }); } catch (e) { say(t("Update failed: {0}", { 0: e })); }
}

async function check(manual: boolean) {
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`);
    if (!response.ok) throw new Error(`GitHub: ${response.status}`);
    const release: { tag_name: string; html_url: string } = await response.json();
    const latest = release.tag_name.replace(/^v/, "");
    if (!newer(latest, VERSION)) return void (manual && say(t("You have the latest version")));
    picker(`Nocta ${latest}`, () => [{ icon: "download", title: t("Download update"), note: VERSION, run: () => install() }]);
  } catch (e) {
    if (manual) say(t("Could not check for updates: {error}", { error: String(e) }));
  }
}

register({ icon: "download", title: t("Check for updates"), run: () => check(true) });
setTimeout(() => check(false), 15_000);
