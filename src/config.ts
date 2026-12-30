import { t } from "./i18n";
//! Settings in the settings folder, the look derived from them, and user.css.
import { invoke } from "@tauri-apps/api/core";
import { onSettings, setSetting, settings, type Settings } from "./settings";

const read = (name: string) => invoke<string | null>("config_read", { name });
export const writeConfig = (name: string, text: string) => invoke("config_write", { name, text });

export async function initConfig() {
  const saved = await read("settings.json");
  if (saved) {
    try {
      for (const [key, value] of Object.entries(JSON.parse(saved))) {
        if (key in settings && typeof value === typeof settings[key as keyof Settings]) setSetting(key as keyof Settings, value as never);
      }
    } catch {
      return; // a broken file is not overwritten: it can be fixed by hand
    }
  }
  let timer = 0;
  const style = document.head.appendChild(document.createElement("style"));
  const own = (await read("user.css")) ?? t("/* Your own Nocta styles. Example: header { background: #000 } */\n");
  await writeConfig("user.css", own);
  onSettings(() => {
    const s = settings;
    style.textContent = `body{font-size:${s.uiFontSize}px;font-family:"${s.uiFont}",sans-serif}
#app,section,main{background-color:${s.editorColor}}
aside{background:${s.sideColor}}
header,#rail,footer{background:${s.barColor}}
.tab.on,#rail button::before{border-color:${s.accent}}
#rail button::before,#st-load b,.resizing .split:active{background:${s.accent}}
input[type=checkbox]{accent-color:${s.accent}}
#rail{display:${s.showRail ? "flex" : "none"}}
footer{visibility:${s.showStatus ? "visible" : "hidden"}}
.tab>button:first-child{height:${s.tabHeight}px}
${own}`;
    clearTimeout(timer);
    timer = window.setTimeout(() => writeConfig("settings.json", JSON.stringify(settings, null, 2)).catch(console.error), 300);
  });
}
