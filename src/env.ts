import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const BARE_TOKEN = /^(polar_oat_|polar_pat_|oat_|pat_|sk_|rk_|re_)/;

export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (!line.includes("=")) {
      if (BARE_TOKEN.test(line)) {
        if (!out.LOCKSTEP_TOKEN) out.LOCKSTEP_TOKEN = line;
        if (!out.POLAR_ACCESS_TOKEN) out.POLAR_ACCESS_TOKEN = line;
      }
      continue;
    }
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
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

export function polarToken(): string | undefined {
  return process.env.LOCKSTEP_TOKEN || process.env.POLAR_ACCESS_TOKEN;
}
