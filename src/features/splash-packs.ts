// Animation packs: intro, loading and idle. They are downloaded and verified on first use.
import { picker } from "../palette";
import { say } from "../ui";
import { register } from "./registry";

const THEMES = ["brush", "thread", "gothic", "bubble"];
const KINDS = [
  { title: "Theme: intro, loading and idle", keys: ["splash", "load", "idle"], packs: THEMES },
  { title: "Splash pack", keys: ["splash"], packs: [...THEMES, "rain", "wave", "drip", "vortex"] },
  { title: "Loading pack", keys: ["load"], packs: THEMES },
  { title: "Idle pack", keys: ["idle"], packs: THEMES },
];

for (const kind of KINDS)
  register({ icon: "download", title: `${kind.title}: choose`, run: () =>
    picker(kind.title, (q) => ["default", ...kind.packs].filter((p) => p.includes(q)).map((pack) => ({
      icon: "download", title: pack, note: "", run: () => {
        for (const key of kind.keys) localStorage.setItem(`nocta-${key}-pack`, pack);
        say("Pack saved");
      },
    }))) });
