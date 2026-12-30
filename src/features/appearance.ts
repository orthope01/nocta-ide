import { t } from "../i18n";
//! Window appearance: density and start screen.
import "../look/look.css";
import { densities, initDensity, setDensity } from "../look/density";
import { initWelcome } from "../look/welcome";
import { register } from "./registry";

initDensity();
initWelcome();
for (const d of densities)
  register({ icon: "settings", title: t("Interface density: {0}", { 0: d.title }), run: () => setDensity(d.id) });
