// Environment bindings to typed settings. The worker refuses to act on any
// webhook until every required binding parses; the error list names the
// binding and never its value.

import { type InstallationsConfig, parseInstallationsJson } from "./config.js";
import { KeyFormatError, parsePrivateKeyPem } from "./jwt.js";
import type { KeyValueStore } from "./store.js";

export type BotEnv = {
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_WEBHOOK_SECRET_PREVIOUS?: string;
  LOCKSTEP_INSTALLATIONS?: string;
  LOCKSTEP_KV?: KeyValueStore;
  GITHUB_API_URL?: string;
  LOCKSTEP_MAX_EVENT_AGE_SECONDS?: string;
  LOCKSTEP_MAX_BODY_BYTES?: string;
  LOCKSTEP_CHECK_NAME?: string;
};

export type Settings = {
  issuer: string;
  privateKeyPem: string;
  webhookSecrets: string[];
  installations: InstallationsConfig;
  apiUrl: string;
  maxEventAgeSeconds: number;
  maxBodyBytes: number;
  checkName: string;
};

export type SettingsResult = { ok: true; settings: Settings } | { ok: false; errors: string[] };

// GitHub keeps deliveries for three days and an operator can redeliver any of
// them, so the default freshness window matches. Replay keys live slightly
// longer than the window so a replay inside the window always hits one.
export const DEFAULT_MAX_EVENT_AGE_SECONDS = 3 * 24 * 60 * 60;
// GitHub delivers payloads up to 25 MB and drops larger events itself. A
// lower cap would answer a legitimate signed push (thousands of commits, long
// messages) with 413 and lose its spec change, so the default is GitHub's own
// cap. An operator who expects no large pushes can lower it.
export const GITHUB_MAX_PAYLOAD_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_BODY_BYTES = GITHUB_MAX_PAYLOAD_BYTES;
export const DEFAULT_CHECK_NAME = "Lockstep";
const MIN_SECRET_LENGTH = 20;

function positiveInt(raw: string | undefined, fallback: number, name: string, max: number, errors: string[]): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) {
    errors.push(`${name}: must be a positive integer no larger than ${max}`);
    return fallback;
  }
  return value;
}

export function parseSettings(env: BotEnv): SettingsResult {
  const errors: string[] = [];

  const issuer = env.GITHUB_APP_CLIENT_ID?.trim() || env.GITHUB_APP_ID?.trim() || "";
  if (issuer === "") errors.push("GITHUB_APP_CLIENT_ID: required (or GITHUB_APP_ID); it is the JWT issuer");
  else if (!/^[A-Za-z0-9.]{1,64}$/.test(issuer)) errors.push("GITHUB_APP_CLIENT_ID: not a client ID or App ID");

  const privateKeyPem = env.GITHUB_APP_PRIVATE_KEY ?? "";
  if (privateKeyPem === "") {
    errors.push("GITHUB_APP_PRIVATE_KEY: required");
  } else {
    try {
      parsePrivateKeyPem(privateKeyPem);
    } catch (error) {
      errors.push(`GITHUB_APP_PRIVATE_KEY: ${error instanceof KeyFormatError ? error.message : "unreadable"}`);
    }
  }

  const webhookSecrets: string[] = [];
  for (const name of ["GITHUB_WEBHOOK_SECRET", "GITHUB_WEBHOOK_SECRET_PREVIOUS"] as const) {
    const value = env[name];
    if (value === undefined || value === "") {
      if (name === "GITHUB_WEBHOOK_SECRET") errors.push(`${name}: required`);
      continue;
    }
    if (value.length < MIN_SECRET_LENGTH) errors.push(`${name}: must be at least ${MIN_SECRET_LENGTH} characters`);
    else webhookSecrets.push(value);
  }

  let installations: InstallationsConfig = { installations: [] };
  if (env.LOCKSTEP_INSTALLATIONS === undefined || env.LOCKSTEP_INSTALLATIONS.trim() === "") {
    errors.push("LOCKSTEP_INSTALLATIONS: required (JSON, see apps/bot/README.md); with no installations every delivery is denied anyway");
  } else {
    const parsed = parseInstallationsJson(env.LOCKSTEP_INSTALLATIONS);
    if (parsed.ok) installations = parsed.config;
    else errors.push(...parsed.errors.map((error) => `LOCKSTEP_INSTALLATIONS: ${error}`));
  }

  const apiUrl = env.GITHUB_API_URL?.trim() || "https://api.github.com";
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._/-]*)?$/.test(apiUrl)) {
    errors.push("GITHUB_API_URL: must be an https URL");
  }

  const maxEventAgeSeconds = positiveInt(env.LOCKSTEP_MAX_EVENT_AGE_SECONDS, DEFAULT_MAX_EVENT_AGE_SECONDS, "LOCKSTEP_MAX_EVENT_AGE_SECONDS", 30 * 24 * 60 * 60, errors);
  const maxBodyBytes = positiveInt(env.LOCKSTEP_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES, "LOCKSTEP_MAX_BODY_BYTES", GITHUB_MAX_PAYLOAD_BYTES, errors);
  const checkName = env.LOCKSTEP_CHECK_NAME?.trim() || DEFAULT_CHECK_NAME;
  if (checkName.length > 100) errors.push("LOCKSTEP_CHECK_NAME: at most 100 characters");

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    settings: { issuer, privateKeyPem, webhookSecrets, installations, apiUrl, maxEventAgeSeconds, maxBodyBytes, checkName },
  };
}
