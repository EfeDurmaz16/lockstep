/**
 * argv to RawArgs for one operation (design-pr7 4.6, 5.6 Parsing and Body): GNU style flags (`--flag=value` and
 * `--flag value`), booleans with `--no-flag`, repeated flags as arrays, `--` before positionals, nested body fields
 * as `--parent.child`, the whole body with `--data` (JSON text, `@file` or `-` for stdin) under field flags, and the
 * context values for the fields a context parameter fills. Text becomes a typed value through the core's coerceText;
 * the core validates it again before anything is sent.
 *
 * Nothing here reads the network or the credential. An unknown flag, an extra positional or a value that is not
 * of its type is a usage failure, which the front prints with up to three suggestions and exit 2.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { makeFailure } from "../core/errors.js";
import { DEFAULT_MAX_ALL } from "../core/paging.js";
import type { Failure } from "../core/result.js";
import type { FieldId, InputRow, OperationRow, UseRow } from "../core/row.js";
import { coerceText } from "../core/coerce.js";
import { isPlainObject, resolveUse, validateValue, type TypeLookup } from "../core/shapes.js";
import type { RawArgs } from "../core/validate.js";
import { closest } from "./tree.js";

export interface GlobalFlags {
  help: boolean;
  version: boolean;
  json: boolean;
  jsonl: boolean;
  raw: boolean;
  fields?: string[];
  limit?: number;
  all: boolean;
  maxAll: number;
  pageSize?: number;
  next?: string;
  yes: boolean;
  /** `--yes=<text>`: yes, and the confirmation text a destructive call on a whole collection asks to be typed. */
  confirmText?: string;
  dryRun: boolean;
  noInput: boolean;
  debug: boolean;
  quiet: boolean;
  noColor: boolean;
  tokenStdin: boolean;
  baseUrl?: string;
  profile?: string;
  timeoutMs?: number;
  retries?: number;
  idempotencyKey?: string;
  data?: string;
}

type BooleanGlobal = "help" | "version" | "json" | "jsonl" | "raw" | "all" | "yes" | "dryRun" | "noInput" | "debug" | "quiet" | "noColor" | "tokenStdin";
type ValueGlobal = "fields" | "limit" | "maxAll" | "pageSize" | "next" | "baseUrl" | "profile" | "timeoutMs" | "retries" | "idempotencyKey" | "data";

const BOOLEAN_GLOBALS: ReadonlyMap<string, BooleanGlobal> = new Map([
  ["help", "help"], ["version", "version"], ["json", "json"], ["jsonl", "jsonl"], ["raw", "raw"], ["all", "all"], ["yes", "yes"],
  ["dry-run", "dryRun"], ["no-input", "noInput"], ["debug", "debug"], ["quiet", "quiet"], ["no-color", "noColor"], ["token-stdin", "tokenStdin"],
]);
const VALUE_GLOBALS: ReadonlyMap<string, ValueGlobal> = new Map([
  ["fields", "fields"], ["limit", "limit"], ["max-all", "maxAll"], ["page-size", "pageSize"], ["next", "next"], ["base-url", "baseUrl"],
  ["profile", "profile"], ["timeout", "timeoutMs"], ["max-retries", "retries"], ["idempotency-key", "idempotencyKey"], ["data", "data"],
]);
const SHORT: ReadonlyMap<string, BooleanGlobal> = new Map([["h", "help"], ["y", "yes"], ["q", "quiet"]]);

export function emptyGlobals(): GlobalFlags {
  return { help: false, version: false, json: false, jsonl: false, raw: false, all: false, maxAll: DEFAULT_MAX_ALL, yes: false, dryRun: false, noInput: false, debug: false, quiet: false, noColor: false, tokenStdin: false };
}

/** True for `--name` (or `-h`) of a global flag. */
export function isGlobalFlag(token: string): boolean {
  if (/^-[a-z]$/i.test(token)) return SHORT.has(token.slice(1));
  const name = token.replace(/^--/, "").split("=")[0]!;
  return BOOLEAN_GLOBALS.has(name) || VALUE_GLOBALS.has(name);
}

/** True when a global flag takes the next token as its value. */
export function globalTakesValue(token: string): boolean {
  return VALUE_GLOBALS.has(token.replace(/^--/, ""));
}

export const GLOBAL_FLAG_NAMES: readonly string[] = [...BOOLEAN_GLOBALS.keys(), ...VALUE_GLOBALS.keys()];

function usage(message: string, init: { next?: Failure["next"] } = {}): Failure {
  return makeFailure("usage", `${message}. Nothing was sent.`, init);
}

function positiveInt(text: string, flag: string, min = 1): number | Failure {
  const value = Number(text);
  return Number.isInteger(value) && value >= min ? value : usage(`--${flag} takes a whole number of at least ${min}, got ${JSON.stringify(text.slice(0, 40))}`);
}

/** Sets one global from its text. Returns a failure for a value that is not of the flag's kind. */
function setGlobal(globals: GlobalFlags, name: ValueGlobal, flag: string, text: string): Failure | undefined {
  switch (name) {
    case "fields":
      globals.fields = [...(globals.fields ?? []), ...text.split(",").map((part) => part.trim()).filter(Boolean)];
      return undefined;
    case "limit":
    case "maxAll":
    case "pageSize":
    case "retries": {
      const value = positiveInt(text, flag, name === "retries" ? 0 : 1);
      if (typeof value !== "number") return value;
      globals[name] = value;
      return undefined;
    }
    case "timeoutMs": {
      const seconds = Number(text);
      if (!Number.isFinite(seconds) || seconds <= 0) return usage(`--timeout takes a number of seconds above 0, got ${JSON.stringify(text.slice(0, 40))}`);
      globals.timeoutMs = Math.round(seconds * 1000);
      return undefined;
    }
    case "next":
    case "baseUrl":
    case "profile":
    case "idempotencyKey":
    case "data":
      globals[name] = text;
      return undefined;
  }
}

/**
 * The non-interactive answer to a typed confirmation, --yes=<the text the prompt would ask for>, before or after the
 * command words: sets yes and the text, and says whether the value was such a text (not true, false or empty).
 */
function takeConfirmText(globals: GlobalFlags, flag: BooleanGlobal, text: string): boolean {
  if (flag !== "yes" || text === "" || text === "true" || text === "false") return false;
  globals.yes = true;
  globals.confirmText = text;
  return true;
}

/**
 * Takes the global flags out of argv (for the commands of the CLI itself and before a leaf is known). The rest keeps
 * its order. An unknown flag is left in the rest for the caller to judge.
 */
export function parseGlobals(argv: readonly string[]): { globals: GlobalFlags; rest: string[]; failure?: Failure } {
  const globals = emptyGlobals();
  const rest: string[] = [];
  for (let at = 0; at < argv.length; at += 1) {
    const token = argv[at]!;
    if (token === "--") {
      rest.push(...argv.slice(at));
      break;
    }
    const short = /^-([a-z])$/i.exec(token);
    if (short && SHORT.has(short[1]!)) {
      globals[SHORT.get(short[1]!)!] = true;
      continue;
    }
    if (!token.startsWith("--")) {
      rest.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = token.slice(2, eq < 0 ? undefined : eq);
    const flag = BOOLEAN_GLOBALS.get(name);
    if (flag) {
      if (eq >= 0) {
        const text = token.slice(eq + 1);
        if (takeConfirmText(globals, flag, text)) continue;
        if (text !== "true" && text !== "false") return { globals, rest, failure: usage(`--${name} takes no value`) };
        globals[flag] = text === "true";
      } else globals[flag] = true;
      continue;
    }
    const valued = VALUE_GLOBALS.get(name);
    if (valued) {
      const text = eq >= 0 ? token.slice(eq + 1) : argv[at + 1];
      if (text === undefined) return { globals, rest, failure: usage(`--${name} needs a value`) };
      if (eq < 0) at += 1;
      const failure = setGlobal(globals, valued, name, text);
      if (failure) return { globals, rest, failure };
      continue;
    }
    rest.push(token);
  }
  return { globals, rest };
}

/** A context value and where it came from. */
export interface ContextValue { value: string; source: "flag" | "env" | "project" | "profile" }
export interface Parsed {
  globals: GlobalFlags;
  raw: RawArgs;
  /** The context values that filled a field, by context name. */
  contextUsed: Record<string, ContextValue>;
}
export interface ParseIo {
  readStdin(): string;
  readFile(path: string): string;
}

/** The type a flag value is coerced against, and whether the flag takes no value. */
function flagKind(use: UseRow, types: TypeLookup): { boolean: boolean; array?: UseRow } {
  try {
    const { shape } = resolveUse(use, types);
    if (shape.k === "scalar" && shape.scalar.k === "boolean") return { boolean: true };
    if (shape.k === "array") return { boolean: false, array: shape.items };
    return { boolean: false };
  } catch {
    return { boolean: false };
  }
}

/** The type of a field inside an object type, by wire name. */
function childUse(use: UseRow, wire: string, types: TypeLookup): UseRow | undefined {
  try {
    const { shape } = resolveUse(use, types);
    if (shape.k === "object") return shape.fields.find((field) => field.wire === wire)?.type ?? (typeof shape.extra === "object" ? shape.extra.values : undefined);
    if (shape.k === "map") return shape.values;
  } catch {
    return undefined;
  }
  return undefined;
}

function coerce(text: string, use: UseRow | undefined, label: string, types: TypeLookup): { ok: true; value: unknown } | { ok: false; failure: Failure } {
  if (!use) {
    // A nested field the type does not name: JSON when it parses as JSON, else the text.
    try {
      return { ok: true, value: JSON.parse(text) as unknown };
    } catch {
      return { ok: true, value: text };
    }
  }
  // `null` sends JSON null for a field the API lets be null, text or not: the one way to clear it from a command line.
  if (text === "null" && nullableUse(use, types)) return { ok: true, value: null };
  const out = coerceText(text, use, types);
  if (!out.ok) return { ok: false, failure: usage(`${label} should be ${out.expected}, got ${JSON.stringify(text.slice(0, 60))}`) };
  // The value against its type (an enum's values, a range, a pattern), so every bad value is named before anything runs.
  const problem = validateValue(out.value, use, types, { direction: "request", maxViolations: 1 })[0];
  return problem ? { ok: false, failure: usage(`${label} should be ${problem.expected}, got ${JSON.stringify(text.slice(0, 60))}`) } : { ok: true, value: out.value };
}

function nullableUse(use: UseRow, types: TypeLookup): boolean {
  try {
    return resolveUse(use, types).nullable;
  } catch {
    return false;
  }
}

/** The flag a field takes: its own, or --<kebab-case wire name> for a positional (`--id` beside `<id>`). */
function flagNameOf(input: InputRow): string {
  return input.flag ? input.flag.replace(/^--/, "") : input.wire.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}

/** The value of a flag that reads a file or stdin: `@path`, `-`. */
function readSource(text: string, io: ParseIo, label: string): { ok: true; text: string } | { ok: false; failure: Failure } {
  try {
    if (text === "-") return { ok: true, text: io.readStdin() };
    if (text.startsWith("@") && text.length > 1) return { ok: true, text: io.readFile(text.slice(1)) };
  } catch (error) {
    return { ok: false, failure: usage(`${label} could not be read: ${error instanceof Error ? error.message : String(error)}`) };
  }
  return { ok: true, text };
}

/** One usage failure for every bad value at once (`--page-size abc --status bogus` names both). */
function allProblems(problems: readonly Failure[]): Failure {
  if (problems.length === 1) return problems[0]!;
  const bare = problems.map((problem) => problem.message.replace(/\. Nothing was sent\.$/, ""));
  return makeFailure("usage", `${problems.length} problems: ${bare.join("; ")}. Nothing was sent.`, {
    fields: bare.map((message) => ({ path: /^(--?[\w.-]+|<[^>]+>)/.exec(message)?.[1] ?? "", message, code: "invalid" })),
  });
}

/**
 * The raw arguments of one call from the words after the command path. `context` holds the values a context
 * parameter has outside the command line (env, the project file, the profile); a flag always wins over them.
 * A value that is not of its type does not stop the parse: every such problem is reported in one failure.
 */
export function parseLeaf(row: OperationRow, rest: readonly string[], io: ParseIo, context: Readonly<Record<string, ContextValue>>, types: TypeLookup): { ok: true; parsed: Parsed } | { ok: false; failure: Failure } {
  const globals = emptyGlobals();
  const byFlag = new Map<string, InputRow>();
  for (const input of row.inputs) {
    if (!input.flag || input.position !== undefined) continue;
    const name = input.flag.replace(/^--/, "");
    // A field whose flag is a global one (the page size, the idempotency key, the list token) is set through it.
    if (BOOLEAN_GLOBALS.has(name) || VALUE_GLOBALS.has(name)) continue;
    if (!byFlag.has(name)) byFlag.set(name, input);
  }
  const positionals = row.inputs.filter((input) => input.position !== undefined).sort((a, b) => a.position! - b.position!);
  // A positional also takes its flag form: `orders get --id ord_1` is `orders get ord_1`.
  const byPositionalFlag = new Map<string, InputRow>();
  for (const input of positionals) {
    const name = flagNameOf(input);
    if (name && !byFlag.has(name) && !BOOLEAN_GLOBALS.has(name) && !VALUE_GLOBALS.has(name) && !byPositionalFlag.has(name)) byPositionalFlag.set(name, input);
  }
  const texts = new Map<FieldId, string[]>();
  const positionalTexts = new Map<FieldId, string>();
  const nested: Array<{ input: InputRow; path: string[]; text: string; flag: string }> = [];
  const words: string[] = [];
  const problems: Failure[] = [];
  const known = (): string[] => [...byFlag.keys(), ...byPositionalFlag.keys(), ...GLOBAL_FLAG_NAMES];
  const unknown = (flag: string): Failure => {
    const near = closest(flag, known()).map((name) => `--${name}`);
    return usage(`unknown flag --${flag}${near.length ? ` (did you mean ${near.join(", ")}?)` : ""}`);
  };

  for (let at = 0; at < rest.length; at += 1) {
    const token = rest[at]!;
    if (token === "--") {
      words.push(...rest.slice(at + 1));
      break;
    }
    const short = /^-([a-z])$/i.exec(token);
    if (short) {
      const flag = SHORT.get(short[1]!);
      if (!flag) return { ok: false, failure: usage(`unknown flag ${token}`) };
      globals[flag] = true;
      continue;
    }
    if (!token.startsWith("--")) {
      words.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const name = token.slice(2, eq < 0 ? undefined : eq);
    const inline = eq >= 0 ? token.slice(eq + 1) : undefined;
    const takeValue = (): string | undefined => {
      if (inline !== undefined) return inline;
      const next = rest[at + 1];
      if (next === undefined || (next.startsWith("--") && next !== "--")) return undefined;
      at += 1;
      return next;
    };
    const booleanGlobal = BOOLEAN_GLOBALS.get(name);
    if (booleanGlobal && !byFlag.has(name)) {
      if (inline !== undefined && takeConfirmText(globals, booleanGlobal, inline)) continue;
      if (inline !== undefined && inline !== "true" && inline !== "false") return { ok: false, failure: usage(`--${name} takes no value`) };
      globals[booleanGlobal] = inline === undefined || inline === "true";
      continue;
    }
    const valueGlobal = VALUE_GLOBALS.get(name);
    if (valueGlobal) {
      const text = takeValue();
      if (text === undefined) return { ok: false, failure: usage(`--${name} needs a value`) };
      const failure = setGlobal(globals, valueGlobal, name, text);
      if (failure) problems.push(failure);
      continue;
    }
    const input = byFlag.get(name);
    if (input) {
      const kind = flagKind(input.type, types);
      let text: string | undefined;
      if (kind.boolean) {
        text = inline ?? "true";
      } else {
        text = takeValue();
        if (text === undefined) return { ok: false, failure: usage(`--${name} needs a value`) };
      }
      texts.set(input.id, [...(texts.get(input.id) ?? []), text]);
      continue;
    }
    const positional = byPositionalFlag.get(name);
    if (positional) {
      const text = takeValue();
      if (text === undefined) return { ok: false, failure: usage(`--${name} needs a value`) };
      if (positionalTexts.has(positional.id)) return { ok: false, failure: usage(`--${name} was given twice and takes one value`) };
      positionalTexts.set(positional.id, text);
      continue;
    }
    if (name.startsWith("no-")) {
      const negated = byFlag.get(name.slice(3));
      if (negated && flagKind(negated.type, types).boolean && inline === undefined) {
        texts.set(negated.id, [...(texts.get(negated.id) ?? []), "false"]);
        continue;
      }
    }
    const dot = name.indexOf(".");
    if (dot > 0) {
      const parent = byFlag.get(name.slice(0, dot));
      if (parent && parent.in === "body") {
        const text = takeValue();
        if (text === undefined) return { ok: false, failure: usage(`--${name} needs a value`) };
        nested.push({ input: parent, path: name.slice(dot + 1).split("."), text, flag: name });
        continue;
      }
    }
    return { ok: false, failure: unknown(name) };
  }

  if (!row.page) {
    const used = [globals.limit !== undefined ? "limit" : "", globals.all ? "all" : "", globals.pageSize !== undefined ? "page-size" : "", globals.next !== undefined ? "next" : ""].filter(Boolean);
    if (used.length) return { ok: false, failure: usage(`--${used[0]} applies to lists only, and ${row.cli.path.join(" ")} is not a list`) };
  }
  if (globals.all && (globals.limit !== undefined || globals.next !== undefined)) return { ok: false, failure: usage("--all cannot be used with --limit or --next") };
  if ((globals.json ? 1 : 0) + (globals.jsonl ? 1 : 0) + (globals.raw ? 1 : 0) > 1) return { ok: false, failure: usage("choose one of --json, --jsonl and --raw") };

  const values: Record<FieldId, unknown> = {};
  // The CLI before PR 7 took every path parameter as a word, in path order: `repos get octo hello` for
  // GET /repos/{owner}/{repo}, where owner and repo are now context flags. When the words are more than the
  // positionals and exactly fill the path parameters not given as flags, that older grammar is the only reading,
  // so the words fill those parameters in path order. Any other count is refused below, as before.
  if (words.length > positionals.filter((input) => !positionalTexts.has(input.id)).length) {
    const inPathOrder = row.inputs.filter((input) => input.in === "path" && row.path.includes(`{${input.wire}}`)).sort((a, b) => row.path.indexOf(`{${a.wire}}`) - row.path.indexOf(`{${b.wire}}`));
    const free = inPathOrder.filter((input) => !positionalTexts.has(input.id) && !texts.has(input.id));
    if (free.length === words.length && free.every((input) => input.position !== undefined || byFlag.get(flagNameOf(input)) === input)) {
      for (const [at, text] of words.entries()) {
        const input = free[at]!;
        if (input.position !== undefined) positionalTexts.set(input.id, text);
        else texts.set(input.id, [text]);
      }
      words.length = 0;
    }
  }
  // Words fill the positionals in order, past the ones given in their flag form.
  const open = positionals.filter((input) => !positionalTexts.has(input.id));
  if (words.length > open.length) {
    const extra = words[open.length]!;
    return { ok: false, failure: usage(`unexpected argument ${JSON.stringify(extra.slice(0, 60))}: ${row.cli.path.join(" ")} takes ${positionals.length ? positionals.map((input) => `<${input.wire}>`).join(" ") : "no arguments"}`) };
  }
  for (const [at, text] of words.entries()) positionalTexts.set(open[at]!.id, text);
  for (const input of positionals) {
    const text = positionalTexts.get(input.id);
    if (text === undefined) continue;
    const out = coerce(text, input.type, `<${input.wire}>`, types);
    if (out.ok) values[input.id] = out.value;
    else problems.push(out.failure);
  }
  for (const [id, list] of texts) {
    const input = row.inputs.find((candidate) => candidate.id === id)!;
    const label = input.flag ?? `--${input.wire}`;
    const kind = flagKind(input.type, types);
    if (kind.array && !(list.length === 1 && list[0]!.trim().startsWith("["))) {
      const items: unknown[] = [];
      for (const text of list) {
        const out = coerce(text, kind.array, label, types);
        if (out.ok) items.push(out.value);
        else problems.push(out.failure);
      }
      values[id] = items;
      continue;
    }
    if (list.length > 1) return { ok: false, failure: usage(`${label} was given ${list.length} times and takes one value`) };
    let text = list[0]!;
    const resolved = (() => {
      try {
        return resolveUse(input.type, types).shape.k;
      } catch {
        return undefined;
      }
    })();
    // A JSON flag reads @file and - like --data.
    if (resolved === "object" || resolved === "map" || resolved === "array" || resolved === "tuple") {
      const read = readSource(text, io, label);
      if (!read.ok) return read;
      text = read.text;
    }
    const out = coerce(text, input.type, label, types);
    if (out.ok) values[id] = out.value;
    else problems.push(out.failure);
  }
  const started = new Set<string>();
  for (const entry of nested) {
    const base = values[entry.input.id];
    const target: Record<string, unknown> = isPlainObject(base) ? base : {};
    if (base !== undefined && !isPlainObject(base)) return { ok: false, failure: usage(`--${entry.flag} sets a field inside ${entry.input.flag}, which was given as a whole value`) };
    let at = target;
    let use: UseRow | undefined = entry.input.type;
    for (const [depth, part] of entry.path.entries()) {
      use = use ? childUse(use, part, types) : undefined;
      if (depth === entry.path.length - 1) {
        // A nested array field takes values as a top-level array flag does: a plain word is one item and each repeat
        // adds one; a JSON array is the whole value.
        const item = use ? flagKind(use, types).array : undefined;
        if (item && !entry.text.trim().startsWith("[")) {
          const out = coerce(entry.text, item, `--${entry.flag}`, types);
          // The first flag replaces an array the parent was given as a whole, as any field flag overrides it.
          const key = [entry.input.id, ...entry.path].join("\u0000");
          const list = at[part];
          if (out.ok && started.has(key) && Array.isArray(list)) list.push(out.value);
          else if (out.ok) at[part] = [out.value];
          else problems.push(out.failure);
          started.add(key);
          continue;
        }
        const out = coerce(entry.text, use, `--${entry.flag}`, types);
        if (out.ok) at[part] = out.value;
        else problems.push(out.failure);
      } else {
        const next = at[part];
        at = isPlainObject(next) ? next : (at[part] = {}) as Record<string, unknown>;
      }
    }
    values[entry.input.id] = target;
  }
  if (problems.length) return { ok: false, failure: allProblems(problems) };

  const contextUsed: Record<string, ContextValue> = {};
  for (const input of row.inputs) {
    if (!input.context || values[input.id] !== undefined) continue;
    const found = context[input.context];
    if (!found) continue;
    const out = coerce(found.value, input.type, `context ${input.context}`, types);
    if (!out.ok) return out;
    values[input.id] = out.value;
    contextUsed[input.context] = found;
  }

  const raw: RawArgs = { values };
  if (globals.data !== undefined) {
    if (!row.body) return { ok: false, failure: usage(`${row.cli.path.join(" ")} takes no request body, so --data does not apply`) };
    const read = readSource(globals.data, io, "--data");
    if (!read.ok) return read;
    if (row.body.encoding === "json" || row.body.encoding === "form" || row.body.encoding === "multipart") {
      try {
        raw.body = JSON.parse(read.text) as unknown;
      } catch {
        return { ok: false, failure: usage("--data is not valid JSON") };
      }
    } else raw.body = read.text;
  }
  return { ok: true, parsed: { globals, raw, contextUsed } };
}
