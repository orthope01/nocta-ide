import { t } from "../i18n";
//! Start screen with large actions.
import { playOnce } from "../frames";
import { quickOpen } from "../palette";
import { settings } from "../settings";
import { $, el } from "../ui";

const ACTIONS = [
  { icon: "folder-open", title: t("Open folder"), key: "Ctrl+O", run: () => $("#open").click() },
  { icon: "search", title: t("Go to file"), key: "Ctrl+P", run: () => void quickOpen() },
  { icon: "command", title: t("All commands"), key: "F1", run: () => $("#actions button").click() },
];

// now and then under the logo: ripples or a blot
function idleSplashes() {
  const canvas = $("#idle") as HTMLCanvasElement;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  // offsetParent === null: the start screen or its parent is hidden
  const visible = () => canvas.offsetParent !== null && document.visibilityState === "visible" && settings.animations && !calm.matches;
  let n = 0;
  const next = async () => {
    if (visible()) {
      try {
        await playOnce(canvas, `idle${(n++ % 2) + 1}`, 90, 30, visible);
      } catch (e) {
        console.error(e);
      }
      canvas.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height);
    }
    setTimeout(next, 6000);
  };
  setTimeout(next, 1500);
}

export function initWelcome() {
  const list = el("nav", "start");
  for (const action of ACTIONS) {
    const button = el("button");
    const icon = Object.assign(el("img"), { src: `/icons/${action.icon}.svg`, alt: "" });
    button.append(icon, el("span", "", action.title), el("kbd", "", action.key));
    button.onclick = action.run;
    list.append(button);
  }
  $("#welcome").append(list);
  idleSplashes();
}
