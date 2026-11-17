import { readFileSync } from "node:fs";
import { type InstallationsConfig, parseInstallationsJson } from "../src/config.js";

// Fixture payloads carry 2026-11-17T09:00:00Z as their signed timestamp.
export const FIXTURE_TIME = Math.floor(Date.parse("2026-11-17T09:00:00Z") / 1000);

export type Payload = Record<string, unknown>;

export function fixture(name: string): Payload {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")) as Payload;
}

export function exampleConfig(): InstallationsConfig {
  const parsed = parseInstallationsJson(readFileSync(new URL("../examples/installations.example.json", import.meta.url), "utf8"));
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  return parsed.config;
}

// Edits a nested field of a JSON payload in place, e.g.
// setPath(payload, "installation.id", 9999). Throws on a missing parent so a
// fixture typo fails the test instead of silently adding a key.
export function setPath(payload: Payload, path: string, value: unknown): Payload {
  const keys = path.split(".");
  let node: Record<string, unknown> = payload;
  for (const key of keys.slice(0, -1)) {
    const next = node[key];
    if (typeof next !== "object" || next === null) throw new Error(`fixture has no ${path}`);
    node = next as Record<string, unknown>;
  }
  node[keys[keys.length - 1] as string] = value;
  return payload;
}

export function getPath(payload: unknown, path: string): unknown {
  let node: unknown = payload;
  for (const key of path.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}
