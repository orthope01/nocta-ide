//! Feature registry: a module in this folder registers its own commands.
import type { Command } from "../palette";
import { say } from "../ui";

export const registry: Command[] = [];

/** key looks like "Ctrl+Alt+K": keybindings.ts handles shortcuts. */
export function register(command: Command) {
  registry.push(command);
}

export const report = (what: string) => (e: unknown) => say(`${what}: ${e instanceof Error ? e.message : e}`);

