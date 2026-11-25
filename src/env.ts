// The bench's .env loader. The lockstep CLI no longer calls it: it reads an env file only with
// --env-file, through src/runtime (see docs/security.md). bench/cli.ts still loads .env and
// .env.local for the lab instruments, so this stays until that stick file stops importing it.
// KEY=value lines go through the runtime's one parser (parseEnvFile), so names that can load code
// (NODE_OPTIONS, PYTHONPATH and the rest of ENV_NEVER) are dropped here too.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnvFile } from "./runtime/env.js";

const BARE_TOKEN = /^(polar_oat_|polar_pat_|oat_|pat_|sk_|rk_|re_)/;

/** parseEnvFile, plus the bench's bare-line promotion: a line that is only a Polar or vendor token becomes LOCKSTEP_TOKEN and POLAR_ACCESS_TOKEN. */
export function parseEnvText(text: string): Record<string, string> {
  const { values, refused } = parseEnvFile(text);
  const out: Record<string, string> = { ...values };
  const lines = text.split(/\r?\n/);
  for (const item of refused) {
    if (item.why !== "malformed") continue;
    const line = (lines[Number(item.name.replace(/^line /, "")) - 1] ?? "").trim();
    if (line.includes("=") || !BARE_TOKEN.test(line)) continue;
    out.LOCKSTEP_TOKEN ??= line;
    out.POLAR_ACCESS_TOKEN ??= line;
  }
  return out;
}

export function loadEnv(cwd = process.cwd()): Record<string, string> {
  if (process.env.LOCKSTEP_DISABLE_ENV_FILE === "1") return {};
  const loaded: Record<string, string> = {};
  for (const name of [".env", ".env.local"]) {
    const path = resolve(cwd, name);
    if (!existsSync(path)) continue;
    const parsed = parseEnvText(readFileSync(path, "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      if (process.env[key]) continue;
      process.env[key] = value;
      loaded[key] = value;
    }
  }
  if (!process.env.LOCKSTEP_TOKEN && process.env.POLAR_ACCESS_TOKEN) {
    process.env.LOCKSTEP_TOKEN = process.env.POLAR_ACCESS_TOKEN;
  }
  if (!process.env.POLAR_ACCESS_TOKEN && process.env.LOCKSTEP_TOKEN) {
    process.env.POLAR_ACCESS_TOKEN = process.env.LOCKSTEP_TOKEN;
  }
  return loaded;
}
