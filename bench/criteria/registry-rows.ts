// The command registry of a Lockstep tree, read from src/commands/index.ts (one row per line).
// Shared by the system criteria that check the CLI against its own table (CG-10, CS-08).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface RegistryRow {
  name: string;
  hidden: boolean;
  group?: string;
}

export function registryRows(root: string): RegistryRow[] | undefined {
  const path = join(root, "src", "commands", "index.ts");
  if (!existsSync(path)) return undefined;
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => /^\s*\{\s*name:\s*"([^"]+)"(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => Boolean(match))
    .map((match) => ({ name: match[1]!, hidden: /\bhidden:\s*true\b/.test(match[2]!), ...(/group:\s*"([^"]+)"/.exec(match[2]!)?.[1] ? { group: /group:\s*"([^"]+)"/.exec(match[2]!)![1]! } : {}) }));
}
