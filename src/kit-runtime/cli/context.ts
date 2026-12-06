/**
 * Scope values of the kit CLI (design-pr7 4.6, 5.6 Context): a value that fills the same argument on every command
 * that takes it (an account id, a project). The order is the flag (parseLeaf), then the environment variable of the
 * context parameter, then the nearest .<bin>/context.json walking up from the working directory, then the active
 * profile. `context set` and `context clear` write only .<bin>/context.json; the CLI writes nothing else outside its
 * config directory. The project's settings (.<bin>/config.json, read here and never written) follow the same walk.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeFailure, FailureError } from "../core/errors.js";
import type { ContextRow } from "../core/row.js";
import { isPlainObject } from "../core/shapes.js";
import type { ContextValue } from "./parse.js";

export const CONTEXT_SCHEMA = "lockstep.context/1";
export interface ContextFile { schema: typeof CONTEXT_SCHEMA; values: Record<string, string> }

/** The project folder's file name: .<bin>/context.json. */
export function contextFileName(bin: string): string {
  return join(`.${bin}`, "context.json");
}

/** The nearest .<bin>/context.json at or above `cwd`, if any. */
export function findContextFile(cwd: string, bin: string): string | undefined {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const file = join(dir, contextFileName(bin));
    if (existsSync(file)) return file;
    if (dirname(dir) === dir) return undefined;
  }
}

function readContextFile(file: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new FailureError(makeFailure("config_invalid", `${file} is not valid JSON`));
  }
  if (!isPlainObject(parsed) || parsed.schema !== CONTEXT_SCHEMA || !isPlainObject(parsed.values) || Object.values(parsed.values).some((value) => typeof value !== "string")) {
    throw new FailureError(makeFailure("config_invalid", `${file} is not a ${CONTEXT_SCHEMA} file`));
  }
  return { ...(parsed.values as Record<string, string>) };
}

/** The context values outside the command line, each with where it came from. A set and empty variable is ignored. */
export function resolveContext(
  context: readonly ContextRow[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  bin: string,
  profile?: { context?: Record<string, string> },
): Record<string, ContextValue> {
  const out: Record<string, ContextValue> = {};
  if (!context.length) return out;
  const file = findContextFile(cwd, bin);
  const project = file ? readContextFile(file) : {};
  for (const row of context) {
    const fromEnv = env[row.env];
    if (fromEnv !== undefined && fromEnv !== "") out[row.name] = { value: fromEnv, source: "env" };
    else if (project[row.name] !== undefined) out[row.name] = { value: project[row.name]!, source: "project" };
    else if (profile?.context?.[row.name] !== undefined) out[row.name] = { value: profile.context[row.name]!, source: "profile" };
  }
  return out;
}

export const PROJECT_CONFIG_SCHEMA = "lockstep.config/1";
const PROJECT_KEYS = new Set(["schema", "baseUrl", "profile"]);

/** The project folder's settings file: .<bin>/config.json. */
export function projectConfigName(bin: string): string {
  return join(`.${bin}`, "config.json");
}

/**
 * The project layer of the settings (design-pr7 5.6 Config): the nearest .<bin>/config.json at or above `cwd`, read
 * as { schema, baseUrl?, profile? }. It comes after the flag and the variable and before the stored profile. A file
 * that is not that shape, or that holds a key it does not know, is config_invalid: a typo fails instead of being
 * ignored, and a credential never sits in a file a repository can carry.
 */
export function readProjectConfig(cwd: string, bin: string): { file: string; baseUrl?: string; profile?: string } | undefined {
  let file: string | undefined;
  for (let dir = cwd; ; dir = dirname(dir)) {
    const candidate = join(dir, projectConfigName(bin));
    if (existsSync(candidate)) {
      file = candidate;
      break;
    }
    if (dirname(dir) === dir) return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new FailureError(makeFailure("config_invalid", `${file} is not valid JSON`));
  }
  if (!isPlainObject(parsed) || parsed.schema !== PROJECT_CONFIG_SCHEMA) throw new FailureError(makeFailure("config_invalid", `${file} is not a ${PROJECT_CONFIG_SCHEMA} file`));
  const unknown = Object.keys(parsed).filter((key) => !PROJECT_KEYS.has(key));
  if (unknown.length) {
    const secret = unknown.find((key) => /token|key|secret|credential|password/i.test(key));
    throw new FailureError(makeFailure("config_invalid", secret
      ? `${file} holds ${JSON.stringify(secret)}: a project file never holds a credential; use auth login or the environment`
      : `${file} holds ${unknown.map((key) => JSON.stringify(key)).join(", ")}, which it does not know; it takes baseUrl and profile`));
  }
  for (const key of ["baseUrl", "profile"] as const) {
    if (parsed[key] !== undefined && typeof parsed[key] !== "string") throw new FailureError(makeFailure("config_invalid", `${key} in ${file} is not a string`));
  }
  return { file, ...(typeof parsed.baseUrl === "string" ? { baseUrl: parsed.baseUrl } : {}), ...(typeof parsed.profile === "string" ? { profile: parsed.profile } : {}) };
}

/**
 * Sets (or with `value` undefined, removes) one value in the nearest .<bin>/context.json, creating it in `cwd` when
 * there is none. Returns the file written.
 */
export function setContext(cwd: string, bin: string, name: string, value: string | undefined): string {
  const file = findContextFile(cwd, bin) ?? join(cwd, contextFileName(bin));
  const values = existsSync(file) ? readContextFile(file) : {};
  if (value === undefined) delete values[name];
  else values[name] = value;
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  const body: ContextFile = { schema: CONTEXT_SCHEMA, values };
  writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`);
  renameSync(temp, file);
  return file;
}
