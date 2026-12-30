// Interface language commands; the translation itself lives in i18n.ts.
import { changeLanguage } from "../settings";
import { register } from "./registry";

for (const [id, name] of [["en", "English"], ["ru", "Русский"], ["zh", "中文"], ["ja", "日本語"]])
  register({ icon: "globe", title: `Language: ${name}`, run: () => changeLanguage(id) });
