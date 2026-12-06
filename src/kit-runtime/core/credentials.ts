/**
 * Where a call goes and what it carries (design-pr7 4.4, 5.6): the base URL, the credential and the profile file.
 *
 * Rules: an explicit value is never replaced by a later source. A base URL or credential variable that is set and
 * empty, or a base URL that is not an http or https URL, is config_invalid. A stored credential is bound to the origin
 * it was stored for and is never sent to another origin. The core reads no environment variable itself: the
 * environment is an argument, so a test or a front decides what it holds.
 *
 * The profile file is <configDir>/profiles.json, mode 0600 in a 0700 directory. A file other users can read is refused
 * when it holds a credential.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FailureError, makeFailure } from "./errors.js";
import type { IdentityRow } from "./row.js";
import { isPlainObject } from "./shapes.js";

export { redact } from "./sanitize.js";

export type CredentialSource = "stdin" | "env" | "profile" | "none";
export interface ResolvedTarget {
  baseUrl: string;
  baseUrlSource: "flag" | "env" | "project" | "profile" | "spec";
  credential?: { env: string; value: string; source: Exclude<CredentialSource, "none"> };
  /** Credentials of the other schemes, keyed by scheme id (IdentityRow.extraCredentialEnv). */
  extra: Record<string, string>;
  profile?: string;
  production: boolean;
}
/**
 * A project's settings (a front reads them from a file in the working tree, the CLI's .<bin>/config.json): they come
 * after the flag and the variable and before the stored profile. Never a credential. A base URL here must be one of
 * the spec's servers, so a cloned project cannot send a credential from the environment to a host of its choosing.
 */
export interface ProjectSettings { file: string; baseUrl?: string; profile?: string }
export interface TargetInputs { flags: { baseUrl?: string; profile?: string }; env: Record<string, string | undefined>; stdinToken?: string; configDir: string; project?: ProjectSettings }

export interface StoredProfile { baseUrl?: string; credential?: string; origin?: string; context?: Record<string, string> }
export const PROFILES_FILE = "profiles.json";
export const PROFILES_SCHEMA = "lockstep.profiles/1";
export const DEFAULT_PROFILE = "default";
const POSIX = process.platform !== "win32";

function invalid(message: string, detail?: Record<string, unknown>): FailureError {
  return new FailureError(makeFailure("config_invalid", message, { ...(detail ? { detail } : {}) }));
}

/** The URL's origin, or undefined when it is not an http or https URL. */
export function originOf(text: string): string | undefined {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function checkUrl(value: string, where: string): string {
  if (value.trim() === "") throw invalid(`${where} is set and empty; give a URL or unset it`);
  if (!originOf(value.trim())) throw invalid(`${where} is not an http or https URL`);
  return value.trim();
}

/**
 * The kit's config directory, where `auth login` keeps profiles and the MCP server reads them: <PREFIX>_CONFIG_DIR,
 * else %APPDATA%/<cli bin> on Windows, else $XDG_CONFIG_HOME/<cli bin> or ~/.config/<cli bin>. One rule for both
 * fronts, so a credential the CLI stored is the one the MCP server finds. The environment is an argument: the core reads none itself.
 */
export function configDirOf(identity: Pick<IdentityRow, "cliEnv" | "bins">, env: Readonly<Record<string, string | undefined>>, platform: string = process.platform): string {
  const explicit = env[identity.cliEnv.configDir];
  if (explicit !== undefined && explicit.trim() !== "") return explicit;
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, identity.bins.cli);
  const xdg = env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME.trim() !== "" ? env.XDG_CONFIG_HOME : undefined;
  return join(xdg ?? join(env.HOME || homedir(), ".config"), identity.bins.cli);
}

/** Every profile in <configDir>/profiles.json; {} when the file does not exist. Throws config_invalid on a bad file. */
export function readProfiles(configDir: string): Record<string, StoredProfile> {
  const path = join(configDir, PROFILES_FILE);
  if (!existsSync(path)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw invalid(`${path} is not valid JSON`);
  }
  if (!isPlainObject(parsed) || parsed.schema !== PROFILES_SCHEMA || !isPlainObject(parsed.profiles)) throw invalid(`${path} is not a ${PROFILES_SCHEMA} file`);
  const out: Record<string, StoredProfile> = {};
  let holdsCredential = false;
  for (const [name, entry] of Object.entries(parsed.profiles)) {
    if (!isPlainObject(entry)) throw invalid(`${path}: profile ${name} is not an object`);
    const profile: StoredProfile = {};
    for (const key of ["baseUrl", "credential", "origin"] as const) {
      const value = entry[key];
      if (value === undefined) continue;
      if (typeof value !== "string") throw invalid(`${path}: profile ${name}: ${key} is not a string`);
      profile[key] = value;
    }
    if (entry.context !== undefined) {
      if (!isPlainObject(entry.context) || Object.values(entry.context).some((value) => typeof value !== "string")) throw invalid(`${path}: profile ${name}: context is not a map of strings`);
      profile.context = { ...(entry.context as Record<string, string>) };
    }
    if (profile.credential !== undefined) holdsCredential = true;
    out[name] = profile;
  }
  if (holdsCredential && POSIX && (statSync(path).mode & 0o077) !== 0) {
    throw invalid(`${path} holds a credential and other users can read it; run chmod 600 on it`);
  }
  return out;
}

function writeProfiles(configDir: string, profiles: Record<string, StoredProfile>): void {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (POSIX) chmodSync(configDir, 0o700);
  const path = join(configDir, PROFILES_FILE);
  const temp = join(configDir, `.${PROFILES_FILE}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(temp, `${JSON.stringify({ schema: PROFILES_SCHEMA, profiles }, null, 2)}\n`, { mode: 0o600 });
  if (POSIX) chmodSync(temp, 0o600);
  renameSync(temp, path);
}

/**
 * Stores or updates one profile (mode 0600, directory 0700). A credential is bound to an origin: `origin` when given,
 * else the origin of `baseUrl`; a credential with neither is refused. Context values already stored are kept.
 */
export function writeProfile(configDir: string, name: string, profile: { baseUrl?: string; credential?: string; origin?: string }): void {
  if (!name || /[\u0000-\u001f]/.test(name)) throw invalid("a profile needs a name of printable characters");
  if (profile.baseUrl !== undefined) checkUrl(profile.baseUrl, "the profile's base URL");
  const origin = profile.origin !== undefined ? originOf(profile.origin) : profile.baseUrl !== undefined ? originOf(profile.baseUrl) : undefined;
  if (profile.origin !== undefined && !origin) throw invalid("the profile's origin is not an http or https URL");
  if (profile.credential !== undefined && !origin) throw invalid("a stored credential must be bound to an origin: give the base URL it is for");
  const profiles = readProfiles(configDir);
  const before = profiles[name] ?? {};
  profiles[name] = {
    ...before,
    ...(profile.baseUrl !== undefined ? { baseUrl: profile.baseUrl.trim() } : {}),
    ...(profile.credential !== undefined ? { credential: profile.credential } : {}),
    ...(origin !== undefined ? { origin } : {}),
  };
  writeProfiles(configDir, profiles);
}

/** Removes one profile (auth logout). True when it existed. */
export function removeProfile(configDir: string, name: string): boolean {
  const profiles = readProfiles(configDir);
  if (!Object.hasOwn(profiles, name)) return false;
  delete profiles[name];
  writeProfiles(configDir, profiles);
  return true;
}

/** Throws a Failure("config_invalid") when a value is set and not usable. Never falls back from an explicit value. */
export function resolveTarget(identity: IdentityRow, inputs: TargetInputs): ResolvedTarget {
  const env = inputs.env;
  const project = inputs.project;
  const explicitProfile = inputs.flags.profile ?? env[identity.cliEnv.profile] ?? project?.profile;
  if (explicitProfile !== undefined && explicitProfile.trim() === "") {
    throw invalid(`${inputs.flags.profile !== undefined ? "--profile" : env[identity.cliEnv.profile] !== undefined ? identity.cliEnv.profile : `the profile in ${project!.file}`} is set and empty`);
  }
  const profiles = readProfiles(inputs.configDir);
  const profileName = explicitProfile?.trim() ?? (Object.hasOwn(profiles, DEFAULT_PROFILE) ? DEFAULT_PROFILE : undefined);
  if (explicitProfile !== undefined && !Object.hasOwn(profiles, profileName!)) {
    throw invalid(`there is no profile named ${profileName}`, { profiles: Object.keys(profiles) });
  }
  const profile = profileName !== undefined ? profiles[profileName] : undefined;

  let baseUrl: string;
  let baseUrlSource: ResolvedTarget["baseUrlSource"];
  const envBase = env[identity.baseUrlEnv];
  if (inputs.flags.baseUrl !== undefined) {
    baseUrl = checkUrl(inputs.flags.baseUrl, "--base-url");
    baseUrlSource = "flag";
  } else if (envBase !== undefined) {
    baseUrl = checkUrl(envBase, identity.baseUrlEnv);
    baseUrlSource = "env";
  } else if (project?.baseUrl !== undefined) {
    baseUrl = checkUrl(project.baseUrl, `the base URL in ${project.file}`);
    const servers = identity.servers.map((server) => originOf(server.url)).filter((origin): origin is string => origin !== undefined);
    if (!servers.includes(originOf(baseUrl)!)) {
      throw invalid(`the base URL in ${project.file} is not one of the API's servers (${servers.join(", ") || identity.baseUrl}); a project file may only pick among them. Use --base-url or ${identity.baseUrlEnv} for another host`);
    }
    baseUrlSource = "project";
  } else if (profile?.baseUrl !== undefined) {
    baseUrl = checkUrl(profile.baseUrl, `the base URL of profile ${profileName}`);
    baseUrlSource = "profile";
  } else {
    baseUrl = identity.baseUrl;
    baseUrlSource = "spec";
  }
  const origin = originOf(baseUrl);
  if (!origin) throw invalid(`the base URL ${baseUrl} is not an http or https URL`);

  let credential: ResolvedTarget["credential"];
  const envCredential = env[identity.credentialEnv];
  if (inputs.stdinToken !== undefined) {
    const token = inputs.stdinToken.replace(/\r?\n$/, "");
    if (token.trim() === "") throw invalid("the credential read from stdin is empty");
    credential = { env: identity.credentialEnv, value: token, source: "stdin" };
  } else if (envCredential !== undefined) {
    if (envCredential.trim() === "") throw invalid(`${identity.credentialEnv} is set and empty; give a value or unset it`);
    credential = { env: identity.credentialEnv, value: envCredential, source: "env" };
  } else if (profile?.credential !== undefined) {
    // Bound to the origin it was stored for; a profile written before origins were kept is bound to its own base URL.
    const bound = profile.origin ?? originOf(profile.baseUrl ?? identity.baseUrl);
    if (bound === origin) credential = { env: identity.credentialEnv, value: profile.credential, source: "profile" };
  }

  const extra: Record<string, string> = {};
  for (const [scheme, name] of Object.entries(identity.extraCredentialEnv)) {
    const value = env[name];
    if (value === undefined) continue;
    if (value.trim() === "") throw invalid(`${name} is set and empty; give a value or unset it`);
    extra[scheme] = value;
  }

  const production = identity.servers.some((server) => server.production === true && originOf(server.url) === origin);
  return {
    baseUrl,
    baseUrlSource,
    ...(credential ? { credential } : {}),
    extra,
    ...(profileName !== undefined ? { profile: profileName } : {}),
    production,
  };
}
