/**
 * Scope values of the kit CLI (design-pr7 4.6, 5.6 Context): a value that fills the same argument on every command
 * that takes it (an account id, a project). The order is the flag (parseLeaf), then the environment variable of the
 * context parameter, then the nearest .<bin>/context.json walking up from the working directory, then the active
 * profile. `context set` and `context clear` write only .<bin>/context.json; the CLI writes nothing else outside its
 * config directory.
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
