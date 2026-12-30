import { t } from "../i18n";
//! Settings search.
import { $, el } from "../ui";

const input = Object.assign(el("input"), { ariaLabel: t("Find a setting"), spellcheck: false });
const list = $("#settings");
list.before(input);

function filter() {
  const q = input.value.trim().toLowerCase();
  for (const item of list.querySelectorAll<HTMLElement>("label"))
    item.hidden = !!q && !item.textContent!.toLowerCase().includes(q);
}
input.oninput = filter;
// the settings panel may redraw, the filter must persist
new MutationObserver(filter).observe(list, { childList: true, subtree: true });
