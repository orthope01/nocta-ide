//! All feature modules load themselves: a new file needs no edits here or in main.ts.
import.meta.glob(["./*.ts", "!./index.ts", "!./registry.ts"], { eager: true });
export { registry } from "./registry";
