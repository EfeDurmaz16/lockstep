/**
 * The runtime half of every generated customer CLI.
 *
 * It is the same text in every kit; the command table (`SPEC`), the SDK call
 * table (`CALLS`, `PAGERS`), and `newClient` emitted above it are what change.
 * Keeping behavior here and data there means one fix reaches every CLI, and a
 * reviewer of a generated CLI reads one runtime, not a per-command copy.
 *
 * Authoring rule: this is a String.raw template, so the text below must not
 * contain a backtick or a dollar sign followed by an opening brace. Shell
 * snippets that need one spell it with the "@{" placeholder.
 */
export const CLI_RUNTIME = String.raw`
// ---------------------------------------------------------------------------
// Runtime: identical in every generated CLI. The tables above drive it.
// ---------------------------------------------------------------------------

type ValueType = "string" | "integer" | "number" | "boolean" | "json";

interface CliOption {
  flag: string;
  wire: string;
  in: "path" | "query" | "header" | "cookie" | "body";
  type: ValueType;
  array?: boolean;
  enum?: string[];
  required?: boolean;
  nullable?: boolean;
  default?: string | number | boolean;
  description?: string;
  bodyPath?: string[];
  positional?: boolean;
}

interface CliCommand {
  key: string;
  resource: string;
  name: string;
  aliases: string[];
  summary: string;
  description?: string;
  method: string;
  path: string;
  kind: string;
  options: CliOption[];
  body?: { required: boolean; encoding: string; fields: boolean; binary?: boolean; requiredFields: string[] };
  pager?: { limitWire?: string; cursorWire?: string; cursorPath?: string };
  output: "list" | "object" | "stream" | "empty";
  rowsPath?: string;
  columns?: string[];
  destructive: boolean;
  deprecated: boolean;
  idempotent: boolean;
  examples: string[];
  auth: boolean;
}

interface CliSpec {
  bin: string;
  title: string;
  version: string;
  apiVersion: string;
  description?: string;
  baseUrl: string;
  auth: "none" | "bearer" | "basic" | "apiKey";
  secretNames: string[];
  env: { apiKey: string; baseUrl: string; profile: string; configDir: string; debug: string };
  resources: Array<{ name: string; summary: string; aliases?: string[] }>;
  commands: CliCommand[];
}

interface CallInput {
  path: unknown[];
  body: unknown;
  query: Record<string, unknown> | undefined;
  headers: Record<string, unknown> | undefined;
  cookies: Record<string, unknown> | undefined;
  opts: { signal?: AbortSignal; idempotencyKey?: string };
}

interface ClientInit {
  baseUrl: string;
  token?: string;
  timeout?: number;
  maxRetries?: number;
  headers: Record<string, string>;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

interface FlagDef {
  flag: string;
  type: ValueType;
  description: string;
  short?: string;
  array?: boolean;
  enum?: string[];
  hidden?: boolean;
  placeholder?: string;
}

type OutputMode = "human" | "json" | "jsonl";

/** Stable exit codes. Documented in "help exit-codes" and in the schema dump. */
const EXIT = { ok: 0, failure: 1, usage: 2, auth: 4, interrupted: 130 } as const;

const EXIT_CODES: Array<{ code: number; name: string; meaning: string }> = [
  { code: EXIT.ok, name: "ok", meaning: "Success, including an empty list and a dry run." },
  { code: EXIT.failure, name: "failure", meaning: "The API returned an error, timed out, or could not be reached." },
  { code: EXIT.usage, name: "usage", meaning: "Bad input: unknown command or flag, missing argument, invalid value, or a destructive command without --yes when it cannot ask. Nothing was sent." },
  { code: EXIT.auth, name: "auth", meaning: "No credential, or the API answered 401 or 403." },
  { code: EXIT.interrupted, name: "interrupted", meaning: "Stopped by Ctrl+C." },
];

const GLOBAL_FLAGS: FlagDef[] = [
  { flag: "json", type: "boolean", description: "Print JSON. The default when stdout is not a terminal." },
  { flag: "jsonl", type: "boolean", description: "Print one JSON value per line; lists print one row per line as pages arrive." },
  { flag: "human", type: "boolean", description: "Print tables and key-value views even when stdout is not a terminal." },
  { flag: "fields", type: "string", placeholder: "list", description: "Keep only these comma-separated fields, dot paths allowed: --fields id,customer.email" },
  { flag: "base-url", type: "string", placeholder: "url", description: "API base URL. Wins over the environment and the profile." },
  { flag: "profile", type: "string", placeholder: "name", description: "Credential profile (default: default)." },
  { flag: "timeout", type: "number", placeholder: "seconds", description: "Seconds to wait for each request (default 80)." },
  { flag: "max-retries", type: "integer", placeholder: "n", description: "Retries for requests that are safe to repeat (default 2 for reads, 0 for writes without --idempotency-key)." },
  { flag: "verbose", type: "boolean", description: "Log every request and response line to stderr, credentials redacted." },
  { flag: "debug", type: "boolean", hidden: true, description: "Same as --verbose." },
  { flag: "dry-run", type: "boolean", description: "Print the request that would be sent, then stop. Sends nothing." },
  { flag: "yes", short: "y", type: "boolean", description: "Confirm a destructive command without a prompt." },
  { flag: "no-input", type: "boolean", description: "Never prompt. Implied when stdin is not a terminal, in CI, and under coding agents." },
  { flag: "no-color", type: "boolean", description: "Disable color. NO_COLOR and TERM=dumb do the same." },
  { flag: "help", short: "h", type: "boolean", description: "Show help." },
  { flag: "version", type: "boolean", description: "Print the version." },
];

const SHELLS = ["bash", "zsh", "fish", "powershell"];
const HELP_TOPICS = ["flags", "environment", "exit-codes"];
const AGENT_ENV: Array<[string, string]> = [
  ["CLAUDECODE", "claude_code"], ["CURSOR_AGENT", "cursor"], ["GEMINI_CLI", "gemini_cli"],
  ["CODEX_SANDBOX", "codex"], ["AI_AGENT", "agent"],
];

class CliFailure extends Error {
  readonly exit: number;
  readonly reason: string;
  readonly detail: Record<string, unknown>;
  constructor(exit: number, reason: string, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.exit = exit;
    this.reason = reason;
    this.detail = detail;
  }
}

class DryRunStop extends Error {}

interface RunState {
  mode: OutputMode;
  machine: boolean;
  /** Color on stdout (tables, key-value views). */
  color: boolean;
  /** Color on stderr (errors, hints, verbose lines). */
  errColor: boolean;
  verbose: boolean;
  dryRun: boolean;
  planned?: PlannedRequest;
  /** Said with a dry-run plan, e.g. that the credential in it is a placeholder. */
  planNote?: string;
  interrupted: boolean;
  command?: CliCommand;
  rowsFetched?: number;
}

interface PlannedRequest {
  outcome: "planned";
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function out(text: string): void {
  process.stdout.write(text);
}

function err(text: string): void {
  process.stderr.write(text);
}

function style(state: { color: boolean }, code: string, text: string): string {
  return state.color ? "\u001b[" + code + "m" + text + "\u001b[0m" : text;
}

/** Color for stderr follows stderr's own terminal: 2>err.log on a terminal writes no escape codes. */
function errStyle(state: { errColor: boolean }, code: string, text: string): string {
  return state.errColor ? "\u001b[" + code + "m" + text + "\u001b[0m" : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function env(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

function detectAgent(): string | undefined {
  for (const [name, label] of AGENT_ENV) if (env(name)) return label;
  return undefined;
}

/** Optimal string alignment distance: typos, drops, and swapped neighbours all cost one. */
function editDistance(a: string, b: string): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) {
    rows.push([i]);
    for (let j = 1; j <= b.length; j += 1) rows[i]!.push(i === 0 ? j : 0);
  }
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

function didYouMean(word: string, candidates: string[]): string | undefined {
  const lower = word.toLowerCase();
  const prefixed = candidates.filter((candidate) => candidate.startsWith(lower));
  if (prefixed.length === 1) return prefixed[0];
  let best: string | undefined;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    const score = editDistance(lower, candidate.toLowerCase());
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  const limit = Math.max(1, Math.floor(word.length / 3));
  return best !== undefined && bestScore <= limit ? best : undefined;
}

function suggestion(word: string, candidates: string[]): string {
  const near = didYouMean(word, candidates);
  return near ? " Did you mean '" + near + "'?" : "";
}

function shellWord(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function redactSecret(value: string): string {
  const scheme = /^(Bearer|Basic|Token|Bot)\s+(.+)$/i.exec(value);
  const secret = scheme ? scheme[2] ?? "" : value;
  const masked = secret.length >= 12 ? "****" + secret.slice(-4) : "****";
  return scheme ? scheme[1] + " " + masked : masked;
}

function isSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === "idempotency-key") return false;
  if (SPEC.secretNames.includes(lower)) return true;
  return /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey)$/.test(lower) || /token|secret|password|passwd|session|api[-_]?key/.test(lower);
}

function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (isSecretName(key)) {
        url.searchParams.set(key, "****");
        changed = true;
      }
    }
    // Userinfo is a credential either way: a token often rides as the user name.
    if (url.username || url.password) {
      if (url.username) url.username = "****";
      if (url.password) url.password = "****";
      changed = true;
    }
    return changed ? url.toString() : raw;
  } catch {
    return raw;
  }
}

function redactBody(value: unknown, depth = 0): unknown {
  if (depth > 20) return value;
  if (Array.isArray(value)) return value.map((item) => redactBody(item, depth + 1));
  if (!isRecord(value)) return value;
  const outValue: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    outValue[key] = typeof item === "string" && isSecretName(key) ? redactSecret(item) : redactBody(item, depth + 1);
  }
  return outValue;
}

function readPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.split(".")) {
    if (!part) continue;
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

function project(value: unknown, fields: string[]): unknown {
  if (Array.isArray(value)) return value.map((item) => project(item, fields));
  if (!isRecord(value)) return value;
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    const parts = field.split(".").filter(Boolean);
    let source: unknown = value;
    let target = picked;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (!isRecord(source) || !(part in source)) break;
      source = source[part];
      if (i === parts.length - 1) target[part] = source;
      else {
        if (!isRecord(target[part])) target[part] = {};
        target = target[part] as Record<string, unknown>;
      }
    }
  }
  return picked;
}

/** Rows of a list response: the array itself, the declared rows field, or a lone array field. */
function rowsOf(command: CliCommand | undefined, value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return undefined;
  if (command?.rowsPath) {
    const rows = readPath(value, command.rowsPath);
    if (Array.isArray(rows)) return rows;
  }
  if (command && command.output !== "list") return undefined;
  for (const key of ["data", "items", "results", "records"]) {
    if (Array.isArray(value[key])) return value[key] as unknown[];
  }
  return undefined;
}

/** Apply --fields to the rows of a list response, in place of the rows; other keys stay. */
function projectResult(command: CliCommand | undefined, value: unknown, fields: string[] | undefined): unknown {
  if (!fields?.length) return value;
  if (Array.isArray(value)) return project(value, fields);
  const rows = rowsOf(command, value);
  if (rows && isRecord(value)) {
    const copy: Record<string, unknown> = { ...value };
    const key = command?.rowsPath ?? ["data", "items", "results", "records"].find((name) => Array.isArray(value[name]));
    if (key && !key.includes(".")) {
      copy[key] = project(rows, fields);
      return copy;
    }
  }
  return project(value, fields);
}

// ---------------------------------------------------------------------------
// Argument parsing. Strict: unknown flags and stray arguments are usage errors.
// ---------------------------------------------------------------------------

interface ParsedArgs {
  words: string[];
  positionals: string[];
  values: Map<string, Array<string | boolean>>;
  problems: string[];
}

function globalFlag(token: string): FlagDef | undefined {
  if (token.startsWith("--")) {
    const name = token.slice(2).split("=")[0] ?? "";
    return GLOBAL_FLAGS.find((def) => def.flag === name) ?? (name.startsWith("no-") ? GLOBAL_FLAGS.find((def) => def.flag === name.slice(3) && def.type === "boolean") : undefined);
  }
  return GLOBAL_FLAGS.find((def) => def.short !== undefined && "-" + def.short === token);
}

/** The command words (resource, command, help topic) before the first command-specific flag. */
function leadingWords(argv: string[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token === "--") break;
    if (token.startsWith("-") && token !== "-" && !/^-\d/.test(token)) {
      const def = globalFlag(token);
      if (!def) break;
      if (def.type !== "boolean" && !token.includes("=")) i += 1;
      continue;
    }
    words.push(token);
    if (words[0] !== "help" && words[0] !== "__complete" && words.length >= 2) break;
  }
  return words;
}

function parseArgv(argv: string[], defs: FlagDef[], wordCount: number): ParsedArgs {
  const byName = new Map(defs.map((def) => [def.flag, def]));
  const byShort = new Map(defs.filter((def) => def.short).map((def) => [def.short as string, def]));
  const parsed: ParsedArgs = { words: [], positionals: [], values: new Map(), problems: [] };
  const put = (def: FlagDef, value: string | boolean) => {
    const list = parsed.values.get(def.flag) ?? [];
    if (list.length && !def.array) {
      // A repeated switch is harmless (last one wins); a repeated value is ambiguous.
      if (def.type === "boolean") {
        list[0] = value;
        return;
      }
      parsed.problems.push("--" + def.flag + " was given more than once");
      return;
    }
    list.push(value);
    parsed.values.set(def.flag, list);
  };
  let afterDashes = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (afterDashes || token === "-" || /^-\d/.test(token) || !token.startsWith("-")) {
      if (!afterDashes && parsed.words.length < wordCount) parsed.words.push(token);
      else parsed.positionals.push(token);
      continue;
    }
    if (token === "--") {
      afterDashes = true;
      continue;
    }
    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eq = body.indexOf("=");
      const name = eq >= 0 ? body.slice(0, eq) : body;
      const inline = eq >= 0 ? body.slice(eq + 1) : undefined;
      const def = byName.get(name);
      if (!def && name.startsWith("no-")) {
        const positive = byName.get(name.slice(3));
        if (positive && positive.type === "boolean") {
          if (inline !== undefined) parsed.problems.push("--" + name + " takes no value");
          else put(positive, false);
          continue;
        }
      }
      if (!def) {
        const names = defs.filter((candidate) => !candidate.hidden).map((candidate) => candidate.flag);
        const near = didYouMean(name, names);
        parsed.problems.push("unknown flag --" + name + (near ? ". Did you mean --" + near + "?" : ""));
        // Its value, if it had one, is not a stray argument: one typo is one problem.
        const next = argv[i + 1];
        if (inline === undefined && next !== undefined && !next.startsWith("-")) i += 1;
        continue;
      }
      if (def.type === "boolean") {
        if (inline === undefined) put(def, true);
        else if (/^(true|1|yes)$/i.test(inline)) put(def, true);
        else if (/^(false|0|no)$/i.test(inline)) put(def, false);
        else parsed.problems.push("--" + name + " is a switch; use --" + name + " or --no-" + name);
        continue;
      }
      const next = argv[i + 1];
      // "--name --json" is a missing value, not a name of "--json". A value that starts with -- goes after =.
      const value = inline ?? (next !== undefined && !(next.startsWith("--") && next.length > 2) ? next : undefined);
      if (inline === undefined && value !== undefined) i += 1;
      if (value === undefined) {
        parsed.problems.push("--" + name + " needs a value");
        continue;
      }
      put(def, value);
      continue;
    }
    const short = byShort.get(token.slice(1));
    if (!short) {
      parsed.problems.push("unknown flag " + token);
      continue;
    }
    put(short, true);
  }
  return parsed;
}

function flagValue(parsed: ParsedArgs, flag: string): string | boolean | undefined {
  return parsed.values.get(flag)?.[0];
}

function flagOn(parsed: ParsedArgs, flag: string): boolean {
  return flagValue(parsed, flag) === true;
}

function flagText(parsed: ParsedArgs, flag: string): string | undefined {
  const value = flagValue(parsed, flag);
  return typeof value === "string" ? value : undefined;
}

// ---------------------------------------------------------------------------
// Command lookup and input building
// ---------------------------------------------------------------------------

/** The resource a typed word names: its kebab name, or the SDK's camelCase namespace. */
function resourceFor(word: string | undefined): string | undefined {
  if (word === undefined || SPEC.resources.some((resource) => resource.name === word)) return word;
  return SPEC.resources.find((resource) => resource.aliases?.includes(word))?.name ?? word;
}

function resourceNames(): string[] {
  return SPEC.resources.map((resource) => resource.name);
}

function commandsOf(resource: string): CliCommand[] {
  return SPEC.commands.filter((command) => command.resource === resource);
}

function findCommand(resource: string, name: string): { command?: CliCommand; alias?: string } {
  const rows = commandsOf(resource);
  const exact = rows.find((command) => command.name === name);
  if (exact) return { command: exact };
  const aliased = rows.find((command) => command.aliases.includes(name));
  return aliased ? { command: aliased, alias: name } : {};
}

function commandFlagDefs(command: CliCommand): FlagDef[] {
  const defs: FlagDef[] = command.options.map((option) => ({
    flag: option.flag,
    // The flag form of a path argument always takes a value: --draft alone is a missing id, not "true".
    type: option.positional && option.type === "boolean" ? "string" : option.type,
    description: option.description ?? "",
    ...(option.array ? { array: true } : {}),
    ...(option.enum ? { enum: option.enum } : {}),
  }));
  if (command.pager) {
    defs.push({ flag: "limit", type: "integer", placeholder: "n", description: "Return at most N rows, fetching pages as needed." });
    defs.push({ flag: "all", type: "boolean", description: "Fetch every page." });
  }
  if (command.body) {
    defs.push({ flag: "data", type: "string", placeholder: "json", description: "Request body: inline JSON, @file.json, or - to read stdin. Field flags override its keys." });
    defs.push({ flag: "body", type: "string", hidden: true, description: "Same as --data." });
  }
  if (command.method !== "GET" && command.method !== "QUERY" && !command.options.some((option) => option.flag === "idempotency-key")) {
    defs.push({ flag: "idempotency-key", type: "string", placeholder: "key", description: "Send an Idempotency-Key so the write can be retried safely." });
  }
  return [...defs, ...GLOBAL_FLAGS];
}

function coerceValue(option: CliOption, raw: string | boolean, problems: string[], label = "--" + option.flag): unknown {
  if (typeof raw === "boolean") return raw;
  if (option.nullable && raw === "null") return null;
  switch (option.type) {
    case "integer": {
      const text = raw.trim();
      if (!/^-?\d+$/.test(text)) {
        problems.push(label + " must be an integer, got " + JSON.stringify(raw));
        return undefined;
      }
      if (Number.isSafeInteger(Number(text))) return Number(text);
      // Past 2^53 a JS number is a different integer. A path, query, header, or cookie value is text
      // on the wire, so it goes as typed; a JSON body cannot carry it exactly, so it is refused.
      if (option.in !== "body") return text;
      problems.push(label + " is too large to send exactly as a JSON number (limit 9007199254740991), got " + text);
      return undefined;
    }
    case "number": {
      const parsed = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(parsed)) {
        problems.push(label + " must be a number, got " + JSON.stringify(raw));
        return undefined;
      }
      return parsed;
    }
    case "boolean":
      if (/^(true|1|yes)$/i.test(raw)) return true;
      if (/^(false|0|no)$/i.test(raw)) return false;
      problems.push(label + " must be true or false, got " + JSON.stringify(raw));
      return undefined;
    case "json":
      try {
        return JSON.parse(raw);
      } catch (error) {
        problems.push(label + " must be JSON: " + (error instanceof Error ? error.message : String(error)));
        return undefined;
      }
    default:
      if (option.enum && !option.enum.includes(raw)) {
        problems.push(label + " must be one of " + option.enum.join(", ") + "; got " + JSON.stringify(raw) + suggestion(raw, option.enum));
        return undefined;
      }
      return raw;
  }
}

function readData(raw: string, problems: string[]): unknown {
  let text = raw;
  let source = "--data";
  if (raw === "-") {
    source = "--data from stdin";
    try {
      text = cliFs.readFileSync(0, "utf8");
    } catch (error) {
      problems.push("could not read stdin for --data: " + (error instanceof Error ? error.message : String(error)));
      return undefined;
    }
  } else if (raw.startsWith("@")) {
    source = "--data file " + raw.slice(1);
    try {
      text = cliFs.readFileSync(raw.slice(1), "utf8");
    } catch (error) {
      problems.push("could not read " + raw.slice(1) + ": " + (error instanceof Error ? error.message.replace(/^[A-Z]+: /, "") : String(error)));
      return undefined;
    }
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    problems.push(source + " is not valid JSON: " + (error instanceof Error ? error.message : String(error)));
    return undefined;
  }
}

/** The JSON type check a field flag gets from coerceValue, for a value that arrived inside --data. */
function checkJsonValue(option: CliOption, value: unknown, label: string, problems: string[]): void {
  if (value === null) {
    if (!option.nullable) problems.push(label + " must not be null");
    return;
  }
  if (option.array) {
    if (!Array.isArray(value)) problems.push(label + " must be an array, got " + JSON.stringify(value));
    else value.forEach((item, index) => checkJsonValue({ ...option, array: false, nullable: false }, item, label + "[" + index + "]", problems));
    return;
  }
  const kind = option.type;
  const fits = kind === "string" ? typeof value === "string"
    : kind === "integer" ? Number.isInteger(value)
      : kind === "number" ? typeof value === "number" && Number.isFinite(value)
        : kind === "boolean" ? typeof value === "boolean"
          : true;
  if (!fits) {
    problems.push(label + " must be " + (kind === "integer" ? "an integer" : "a " + kind) + ", got " + JSON.stringify(value));
    return;
  }
  if (kind === "string" && option.enum && !option.enum.includes(value as string)) {
    problems.push(label + " must be one of " + option.enum.join(", ") + "; got " + JSON.stringify(value) + suggestion(value as string, option.enum));
  }
}

function setPath(target: Record<string, unknown>, path: string[], value: unknown): void {
  let cursor = target;
  for (let i = 0; i < path.length - 1; i += 1) {
    const key = path[i]!;
    if (!isRecord(cursor[key])) cursor[key] = {};
    cursor = cursor[key] as Record<string, unknown>;
  }
  cursor[path[path.length - 1]!] = value;
}

function buildInput(command: CliCommand, parsed: ParsedArgs, problems: string[]): CallInput {
  const input: CallInput = { path: [], body: undefined, query: undefined, headers: undefined, cookies: undefined, opts: {} };
  const positionalOptions = command.options.filter((option) => option.positional);
  const free = [...parsed.positionals];
  for (const option of positionalOptions) {
    const fromFlag = parsed.values.get(option.flag)?.[0];
    const raw = fromFlag ?? free.shift();
    if (raw === undefined) {
      problems.push("missing <" + option.flag + ">");
      input.path.push(undefined);
      continue;
    }
    // An empty id (an unset shell variable) would collapse the path: GET /customers/ is the list,
    // DELETE /orgs//requests/7 is a different route. Refuse it before anything is sent. Typed ids
    // already refuse a blank in coerceValue ("must be an integer"), with the type in the message.
    if (typeof raw === "string" && raw.trim() === "" && option.type === "string") {
      problems.push((fromFlag === undefined ? "<" + option.flag + ">" : "--" + option.flag) + " must not be empty");
      input.path.push(undefined);
      continue;
    }
    input.path.push(coerceValue(option, raw, problems, fromFlag === undefined ? "<" + option.flag + ">" : "--" + option.flag));
  }
  for (const extra of free) problems.push("unexpected argument " + JSON.stringify(extra));
  const groups: Record<"query" | "header" | "cookie", Record<string, unknown>> = { query: {}, header: {}, cookie: {} };
  const bodyFields: Array<[CliOption, unknown]> = [];
  for (const option of command.options) {
    if (option.positional) continue;
    const raws = parsed.values.get(option.flag);
    if (!raws?.length) {
      if (option.required && option.in !== "body") problems.push("missing required flag --" + option.flag);
      continue;
    }
    const values = raws.map((raw) => coerceValue(option, raw, problems));
    const value = option.array ? values : values[0];
    if (option.in === "body") bodyFields.push([option, value]);
    else if (option.in !== "path") groups[option.in][option.wire] = value;
  }
  if (Object.keys(groups.query).length) input.query = groups.query;
  if (Object.keys(groups.header).length) input.headers = groups.header;
  if (Object.keys(groups.cookie).length) input.cookies = groups.cookie;
  if (command.body) {
    if (command.body.binary) {
      problems.push("binary multipart uploads are not accepted as JSON; use the TypeScript or Python SDK");
      return input;
    }
    const rawData = flagText(parsed, "data") ?? flagText(parsed, "body");
    let body: unknown = rawData === undefined ? undefined : readData(rawData, problems);
    // --data gets the same typed checks as the field flags: a body with declared fields is an object,
    // and each declared scalar field in it has its declared type. A field flag overrides its key.
    if (body !== undefined && command.body.fields) {
      if (!isRecord(body)) problems.push("--data must be a JSON object for this command, got " + (Array.isArray(body) ? "an array" : JSON.stringify(body)));
      else {
        const overridden = new Set(bodyFields.map(([option]) => (option.bodyPath ?? [option.wire])[0]));
        for (const option of command.options) {
          const path = option.bodyPath ?? [option.wire];
          if (option.in !== "body" || path.length !== 1 || option.type === "json" || overridden.has(path[0]) || !(path[0]! in body)) continue;
          checkJsonValue(option, body[path[0]!], "--data field " + path[0], problems);
        }
      }
    }
    if (bodyFields.length) {
      if (body === undefined) body = {};
      if (!isRecord(body)) problems.push("--data must be a JSON object when field flags are also given");
      else {
        const copy = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
        for (const [option, value] of bodyFields) setPath(copy, option.bodyPath ?? [option.wire], value);
        body = copy;
      }
    }
    if (body === undefined && command.body.required) body = {};
    if (isRecord(body)) {
      const missing = command.body.requiredFields.filter((wire) => !(wire in (body as Record<string, unknown>)));
      for (const wire of missing) {
        const option = command.options.find((candidate) => candidate.in === "body" && candidate.wire === wire);
        problems.push("missing required body field " + (option ? "--" + option.flag : wire) + " (or set it in --data)");
      }
    }
    input.body = body;
  }
  const key = flagText(parsed, "idempotency-key");
  if (key !== undefined && !command.options.some((option) => option.flag === "idempotency-key")) input.opts.idempotencyKey = key;
  return input;
}

// ---------------------------------------------------------------------------
// Configuration and credentials. Precedence: flag, then environment, then profile, then spec.
// ---------------------------------------------------------------------------

interface ConfigFile {
  default_profile?: string;
  profiles: Record<string, { api_key?: string; base_url?: string }>;
}

function configDir(): string {
  const explicit = env(SPEC.env.configDir);
  if (explicit) return explicit;
  if (process.platform === "win32" && env("APPDATA")) return cliPath.join(env("APPDATA") as string, SPEC.bin);
  const base = env("XDG_CONFIG_HOME") ?? cliPath.join(cliOs.homedir(), ".config");
  return cliPath.join(base, SPEC.bin);
}

function configPath(): string {
  return cliPath.join(configDir(), "config.json");
}

function readConfig(): ConfigFile {
  const file = configPath();
  let text: string;
  try {
    text = cliFs.readFileSync(file, "utf8");
  } catch {
    return { profiles: {} };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed)) throw new Error("not an object");
    const profiles = isRecord(parsed.profiles) ? parsed.profiles : {};
    return { ...(typeof parsed.default_profile === "string" ? { default_profile: parsed.default_profile } : {}), profiles: profiles as ConfigFile["profiles"] };
  } catch (error) {
    throw new CliFailure(EXIT.failure, "config_invalid", file + " is not valid JSON: " + (error instanceof Error ? error.message : String(error)), { hint: "fix or delete the file, then run " + SPEC.bin + " auth login" });
  }
}

/** Atomic write, owner-only: the file holds a credential. */
function writeConfig(config: ConfigFile): string {
  const dir = configDir();
  cliFs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = configPath();
  const temp = file + "." + process.pid + ".tmp";
  cliFs.writeFileSync(temp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  cliFs.chmodSync(temp, 0o600);
  cliFs.renameSync(temp, file);
  return file;
}

function profileName(parsed: ParsedArgs, config?: ConfigFile): string {
  return flagText(parsed, "profile") ?? env(SPEC.env.profile) ?? config?.default_profile ?? "default";
}

interface Resolved {
  profile: string;
  key?: string;
  keySource: string;
  baseUrl: string;
  baseUrlSource: string;
}

function resolveTarget(parsed: ParsedArgs): Resolved {
  const fromEnvKey = env(SPEC.env.apiKey);
  const fromFlagUrl = flagText(parsed, "base-url");
  const fromEnvUrl = env(SPEC.env.baseUrl);
  // The profile file is read only when the environment and flags leave a gap.
  const needFile = (SPEC.auth !== "none" && !fromEnvKey) || (!fromFlagUrl && !fromEnvUrl);
  const config = needFile ? readConfig() : { profiles: {} };
  const profile = profileName(parsed, config);
  const stored = config.profiles[profile] ?? {};
  let key: string | undefined;
  let keySource = "none";
  if (SPEC.auth !== "none") {
    if (fromEnvKey) {
      key = fromEnvKey;
      keySource = SPEC.env.apiKey;
    } else if (stored.api_key) {
      key = stored.api_key;
      keySource = "profile " + profile;
    }
  }
  let baseUrl = SPEC.baseUrl;
  let baseUrlSource = "spec";
  if (fromFlagUrl) {
    baseUrl = fromFlagUrl;
    baseUrlSource = "--base-url";
  } else if (fromEnvUrl) {
    baseUrl = fromEnvUrl;
    baseUrlSource = SPEC.env.baseUrl;
  } else if (stored.base_url) {
    baseUrl = stored.base_url;
    baseUrlSource = "profile " + profile;
  }
  try {
    new URL(baseUrl);
  } catch {
    throw new CliFailure(EXIT.usage, "invalid_value", "base URL " + JSON.stringify(baseUrl) + " from " + baseUrlSource + " is not a URL");
  }
  return { profile, ...(key ? { key } : {}), keySource, baseUrl, baseUrlSource };
}

// ---------------------------------------------------------------------------
// HTTP: one fetch wrapper does --verbose and --dry-run, so neither can drift from the real request.
// ---------------------------------------------------------------------------

async function describeRequest(request: Request): Promise<PlannedRequest> {
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    headers[name] = isSecretName(name) ? redactSecret(value) : value;
  });
  let body: unknown;
  const type = request.headers.get("content-type") ?? "";
  if (request.body) {
    if (type.includes("multipart/form-data")) body = "[multipart form data]";
    else {
      const text = await request.clone().text();
      if (type.includes("json")) {
        try {
          body = redactBody(JSON.parse(text));
        } catch {
          body = text;
        }
      } else body = text;
    }
  }
  return { outcome: "planned", method: request.method, url: redactUrl(request.url), headers, ...(body !== undefined ? { body } : {}) };
}

function wrapFetch(state: RunState): ClientInit["fetch"] {
  return async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (state.dryRun) {
      state.planned = await describeRequest(request);
      throw new DryRunStop("dry run");
    }
    const started = Date.now();
    if (state.verbose) {
      const described = await describeRequest(request);
      err(errStyle(state, "2", "> " + described.method + " " + described.url) + "\n");
      for (const [name, value] of Object.entries(described.headers)) err(errStyle(state, "2", "> " + name + ": " + value) + "\n");
    }
    const response = await fetch(request);
    if (state.verbose) {
      err(errStyle(state, "2", "< " + response.status + " " + response.statusText + " (" + (Date.now() - started) + " ms)") + "\n");
      response.headers.forEach((value, name) => {
        if (/^(x-request-id|request-id|retry-after|content-type|x-ratelimit-remaining)$/i.test(name)) {
          err(errStyle(state, "2", "< " + name + ": " + (isSecretName(name) ? redactSecret(value) : value)) + "\n");
        }
      });
    }
    return response;
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.replace(/\s+/g, " ");
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function truncate(text: string, width: number): string {
  return text.length > width ? text.slice(0, width - 3) + "..." : text;
}

function renderTable(state: RunState, rows: unknown[], columns: string[]): string {
  const tty = Boolean(process.stdout.isTTY);
  const cells = rows.map((row) => columns.map((column) => {
    const text = cellText(readPath(row, column));
    return tty ? truncate(text, 48) : text;
  }));
  const header = columns.map((column) => column.toUpperCase());
  const widths = header.map((title, index) => Math.max(title.length, ...cells.map((row) => (row[index] ?? "").length)));
  const line = (row: string[]) => row.map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0))).join("  ").trimEnd();
  return [style(state, "1", line(header)), ...cells.map(line)].join("\n") + "\n";
}

function tableColumns(command: CliCommand | undefined, rows: unknown[], fields: string[] | undefined): string[] {
  if (fields?.length) return fields;
  if (command?.columns?.length) return command.columns;
  const first = rows.find(isRecord);
  if (!first) return [];
  return Object.entries(first).filter(([, value]) => value === null || typeof value !== "object").map(([key]) => key).slice(0, 6);
}

function renderObject(state: RunState, value: unknown): string {
  if (!isRecord(value)) return cellText(value) + "\n";
  const entries = Object.entries(value);
  if (!entries.length) return "(empty)\n";
  const width = Math.min(24, Math.max(...entries.map(([key]) => key.length)));
  return entries.map(([key, item]) => style(state, "1", key.padEnd(width)) + "  " + cellText(item)).join("\n") + "\n";
}

/** Warn, without failing, when a --fields name matches no field of any row: a typo would otherwise print [{}, {}]. */
function warnUnmatchedFields(state: RunState, command: CliCommand | undefined, value: unknown, fields: string[] | undefined): void {
  if (!fields?.length) return;
  const rows = (rowsOf(command, value) ?? (Array.isArray(value) ? value : [value])).filter(isRecord);
  if (!rows.length) return;
  const known = new Set(rows.flatMap((row) => Object.keys(row)));
  const unmatched = fields.filter((field) => !known.has(field.split(".")[0] ?? field));
  if (!unmatched.length) return;
  const message = "--fields " + unmatched.join(",") + " matched no field. Fields here: " + [...known].slice(0, 20).join(", ");
  if (state.machine) err(JSON.stringify({ warning: message, reason: "unknown_field", fields: unmatched }) + "\n");
  else err(errStyle(state, "33", "warning: " + message) + "\n");
}

function printResult(state: RunState, command: CliCommand | undefined, value: unknown, fields: string[] | undefined): void {
  warnUnmatchedFields(state, command, value, fields);
  const shaped = projectResult(command, value, fields);
  if (state.mode === "json") {
    out((shaped === undefined ? "null" : JSON.stringify(shaped)) + "\n");
    return;
  }
  if (state.mode === "jsonl") {
    const rows = command?.output === "list" || command?.output === "stream" ? rowsOf(command, shaped) : undefined;
    if (rows) for (const row of rows) out(JSON.stringify(row) + "\n");
    else out((shaped === undefined ? "null" : JSON.stringify(shaped)) + "\n");
    return;
  }
  if (shaped === undefined || (command?.output === "empty" && (!isRecord(shaped) || !Object.keys(shaped).length))) {
    out("Done.\n");
    return;
  }
  const rows = command?.output === "list" || command?.output === "stream" ? rowsOf(command, shaped) : undefined;
  if (rows) {
    if (!rows.length) out("No " + (command?.resource ?? "rows") + " found.\n");
    else if (!rows.some(isRecord)) out(rows.map(cellText).join("\n") + "\n");
    else out(renderTable(state, rows, tableColumns(command, rows, fields)));
    nextPageHint(state, command, value);
    return;
  }
  out(renderObject(state, shaped));
}

function nextPageHint(state: RunState, command: CliCommand | undefined, value: unknown): void {
  if (!command?.pager || !isRecord(value)) return;
  const cursor = command.pager.cursorPath ? readPath(value, command.pager.cursorPath) : undefined;
  const flag = command.options.find((option) => option.in === "query" && option.wire === command.pager?.cursorWire)?.flag;
  if ((typeof cursor === "string" && cursor) || typeof cursor === "number") {
    err(errStyle(state, "2", "More rows: " + SPEC.bin + " " + command.key + (flag ? " --" + flag + " " + shellWord(String(cursor)) : "") + ", or add --all") + "\n");
  }
}

// ---------------------------------------------------------------------------
// Errors: one mapping from failure to exit code, reason, and the next command to run.
// ---------------------------------------------------------------------------

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed",
  408: "Request Timeout", 409: "Conflict", 410: "Gone", 412: "Precondition Failed", 413: "Payload Too Large",
  415: "Unsupported Media Type", 422: "Unprocessable Entity", 429: "Too Many Requests", 500: "Internal Server Error",
  501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};

interface ApiErrorLike {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  requestId?: string;
  type?: string;
  message?: string;
}

function isApiError(error: unknown): error is ApiErrorLike {
  return error instanceof Error && typeof (error as { status?: unknown }).status === "number";
}

function apiMessage(body: unknown): string | undefined {
  if (typeof body === "string") return body.trim().slice(0, 300) || undefined;
  if (!isRecord(body)) return undefined;
  for (const key of ["message", "error_description", "detail", "error", "title", "description"]) {
    const value = body[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 300);
    if (isRecord(value) && typeof value.message === "string") return value.message.slice(0, 300);
  }
  return undefined;
}

function causeOf(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (current instanceof DryRunStop) return current;
    current = (current as Error & { cause?: unknown }).cause;
  }
  return current;
}

function getCommandFor(command: CliCommand): CliCommand | undefined {
  return commandsOf(command.resource).find((candidate) => candidate.kind === "get" && candidate.options.some((option) => option.positional));
}

function listCommandFor(command: CliCommand): CliCommand | undefined {
  return commandsOf(command.resource).find((candidate) => candidate.kind === "list" && !candidate.options.some((option) => option.positional));
}

/** The legacy error type of each native error kind (runtime/contract.json errors.kinds), for the mapping below. */
const NATIVE_ERROR_TYPES: Record<string, string> = {
  "missing-credential": "auth_provider_error",
  timeout: "timeout",
  aborted: "request_aborted",
  connection: "connection_error",
};

/**
 * A native SDK error (design-pr6 5.6) in the shape this file reads: status 0 when no response arrived, the legacy
 * type of its kind, headers as a record. Errors of an earlier SDK pass through unchanged.
 */
function nativeError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const native = error as Error & { kind?: unknown; status?: unknown; body?: unknown; requestId?: unknown; headers?: unknown };
  if (typeof native.kind !== "string") return error;
  const headers = native.headers instanceof Headers ? Object.fromEntries(native.headers.entries()) : native.headers;
  return Object.assign(new Error(error.message, { cause: error }), {
    status: typeof native.status === "number" ? native.status : 0,
    type: NATIVE_ERROR_TYPES[native.kind] ?? native.kind,
    missingCredential: native.kind === "missing-credential",
    body: native.body,
    ...(typeof native.requestId === "string" ? { requestId: native.requestId } : {}),
    ...(headers && typeof headers === "object" ? { headers } : {}),
  });
}

function toFailure(raw: unknown, state: RunState, input?: CallInput, rawBaseUrl?: string): CliFailure {
  if (raw instanceof CliFailure) return raw;
  const error = nativeError(raw);
  const baseUrl = rawBaseUrl === undefined ? undefined : redactUrl(rawBaseUrl);
  const command = state.command;
  const ids = (input?.path ?? []).map((value) => String(value)).join(" ");
  const route = command ? command.method + " " + command.path : "request";
  const write = command ? !["GET", "QUERY", "HEAD"].includes(command.method) : false;
  const rows = state.rowsFetched === undefined ? {} : { rows_fetched: state.rowsFetched };
  if (state.interrupted) return new CliFailure(EXIT.interrupted, "interrupted", "interrupted" + (write ? "; the write may or may not have reached the API" : ""), rows);
  if (!isApiError(error)) {
    return new CliFailure(EXIT.failure, "internal", error instanceof Error ? error.message : String(error), rows);
  }
  const status = error.status;
  const requestId = error.requestId;
  const base = { status, ...(requestId ? { request_id: requestId } : {}), ...rows };
  const fromApi = apiMessage(error.body);
  const label = status + " " + (STATUS_TEXT[status] ?? "error") + " on " + route + (fromApi ? ": " + fromApi : "");
  const helpLine = command ? SPEC.bin + " " + command.key + " --help" : SPEC.bin + " --help";
  if (error.type === "auth_provider_error") {
    // The SDK refused before any fetch: no credential satisfies the operation's security, or the
    // credential provider threw. Nothing went over the network, so this is never "could not reach".
    const missing = /required/i.test(error.message ?? "") || (error as { missingCredential?: boolean }).missingCredential === true;
    return new CliFailure(EXIT.auth, missing ? "missing_credential" : "auth_failed", (missing ? "no credential for " : "could not get a credential for ") + route + (error.message ? ": " + error.message : ""), { retryable: false, hint: "set " + SPEC.env.apiKey + " or run " + SPEC.bin + " auth login", next: [SPEC.bin + " auth login", SPEC.bin + " auth status"] });
  }
  if (status === 0) {
    if (error.type === "timeout") {
      return new CliFailure(EXIT.failure, "timeout", "no answer from " + (baseUrl ?? "the API") + " within the timeout on " + route, { ...base, retryable: !write, hint: write ? "the write may have happened; check before retrying" : "retry, or raise --timeout", next: [] });
    }
    if (error.type === "request_aborted") return new CliFailure(EXIT.interrupted, "interrupted", "interrupted", base);
    return new CliFailure(EXIT.failure, "connection_failed", "could not reach " + (baseUrl ?? "the API") + " for " + route, { ...base, retryable: true, hint: "check --base-url or " + SPEC.env.baseUrl + " (now " + (baseUrl ?? "unset") + ")", next: [SPEC.bin + " auth status"] });
  }
  if (status === 401) {
    return new CliFailure(EXIT.auth, "unauthenticated", label, { ...base, retryable: false, hint: "set " + SPEC.env.apiKey + " or run " + SPEC.bin + " auth login", next: [SPEC.bin + " auth login", SPEC.bin + " auth status"], body: error.body });
  }
  if (status === 403) {
    return new CliFailure(EXIT.auth, "forbidden", label, { ...base, retryable: false, hint: "the credential is valid but not allowed to call " + route, next: [SPEC.bin + " auth status"], body: error.body });
  }
  if (status === 404) {
    const list = command ? listCommandFor(command) : undefined;
    return new CliFailure(EXIT.failure, "not_found", ids ? label.replace(" on ", " for " + JSON.stringify(ids) + " on ") : label, { ...base, retryable: false, hint: ids ? "no " + (command?.resource ?? "record") + " matched " + ids : "the route was not found; check --base-url", next: list ? [SPEC.bin + " " + list.key] : [], body: error.body });
  }
  if (status === 409 || status === 412) {
    const get = command ? getCommandFor(command) : undefined;
    return new CliFailure(EXIT.failure, "conflict", label, { ...base, retryable: false, hint: "the record changed or already exists; read it again before retrying", next: get && ids ? [SPEC.bin + " " + get.key + " " + ids] : [], body: error.body });
  }
  if (status === 429) {
    const after = Number(error.headers?.["retry-after"]);
    return new CliFailure(EXIT.failure, "rate_limited", label, { ...base, retryable: true, ...(Number.isFinite(after) ? { retry_after: after } : {}), hint: Number.isFinite(after) ? "retry after " + after + " seconds" : "slow down and retry", next: [], body: error.body });
  }
  if (status === 400 || status === 422) {
    return new CliFailure(EXIT.failure, status === 422 ? "validation_failed" : "bad_request", label, { ...base, retryable: false, hint: "the API rejected the input; see " + helpLine, next: [helpLine], body: error.body });
  }
  if (status >= 500) {
    const get = command ? getCommandFor(command) : undefined;
    const list = command ? listCommandFor(command) : undefined;
    const check = get && ids ? SPEC.bin + " " + get.key + " " + ids : list ? SPEC.bin + " " + list.key : undefined;
    return new CliFailure(EXIT.failure, "server_error", label, { ...base, retryable: !write, hint: write ? "outcome unknown: the write may have happened. Check before retrying." : "server error; safe to retry", next: write && check ? [check] : [], body: error.body });
  }
  return new CliFailure(EXIT.failure, "api_error", label, { ...base, retryable: false, next: [helpLine], body: error.body });
}

function printFailure(state: RunState, failure: CliFailure): void {
  if (state.machine) {
    err(JSON.stringify({ error: failure.message, reason: failure.reason, exit_code: failure.exit, ...failure.detail }) + "\n");
    return;
  }
  const lines = [errStyle(state, "31", "error") + ": " + failure.message];
  const detail = failure.detail;
  if (typeof detail.usage === "string") lines.push("usage: " + detail.usage);
  if (Array.isArray(detail.problems) && detail.problems.length > 1) for (const problem of detail.problems) lines.push("  " + String(problem));
  if (detail.body !== undefined && apiMessage(detail.body) === undefined) lines.push("  response: " + truncate(cellText(detail.body), 300));
  if (typeof detail.request_id === "string") lines.push("  request id: " + detail.request_id);
  if (typeof detail.rows_fetched === "number") lines.push("  rows fetched before the failure: " + detail.rows_fetched);
  if (typeof detail.hint === "string") lines.push(errStyle(state, "2", "hint: " + detail.hint));
  const next = Array.isArray(detail.next) ? detail.next.filter((item): item is string => typeof item === "string") : [];
  if (next.length) lines.push(errStyle(state, "2", "next: " + next.join("  |  ")));
  err(lines.slice(0, 8).join("\n") + "\n");
}

function usageFailure(reason: string, problems: string[], usage?: string, next: string[] = []): CliFailure {
  const message = problems.length === 1 ? problems[0]! : problems.length + " problems with the input";
  return new CliFailure(EXIT.usage, reason, message, { problems, ...(usage ? { usage } : {}), next });
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

function usageLine(command: CliCommand): string {
  const args = command.options.filter((option) => option.positional).map((option) => "<" + option.flag + ">");
  const required = command.options.filter((option) => !option.positional && option.required && option.in !== "body").map((option) => "--" + option.flag + " <" + option.type + ">");
  return [SPEC.bin, command.resource, command.name, ...args, ...required, "[flags]"].join(" ");
}

function optionType(option: { type: ValueType; enum?: string[]; array?: boolean }): string {
  const base = option.enum?.length ? option.enum.join("|") : option.type;
  return option.array ? base + ", repeatable" : base;
}

function columnize(rows: Array<[string, string]>, indent = "  "): string[] {
  const width = Math.min(30, Math.max(0, ...rows.map(([left]) => left.length)));
  return rows.map(([left, right]) => (indent + left.padEnd(width) + "  " + right).trimEnd());
}

function commandHelp(command: CliCommand): string {
  const lines: string[] = [command.summary + (command.deprecated ? " (deprecated)" : ""), ""];
  if (command.description) lines.push(command.description, "");
  lines.push("Usage", "  " + usageLine(command), "");
  const args = command.options.filter((option) => option.positional);
  if (args.length) {
    lines.push("Arguments");
    lines.push(...columnize(args.map((option) => ["<" + option.flag + ">", optionType(option) + (option.description ? "  " + option.description : "")])));
    lines.push("");
  }
  const flagRows: Array<[string, string]> = [];
  for (const option of command.options) {
    if (option.positional) continue;
    const where = option.in === "body" ? "body" : option.in;
    const notes = [optionType(option), option.required ? "required" : "", option.default !== undefined ? "default " + String(option.default) : "", option.nullable ? "null allowed" : "", where === "query" ? "" : where].filter(Boolean).join(", ");
    flagRows.push(["--" + option.flag + (option.type === "boolean" ? "" : " <" + (option.type === "json" ? "json" : "value") + ">"), notes + (option.description ? ". " + option.description : "")]);
  }
  for (const def of commandFlagDefs(command)) {
    if (def.hidden || command.options.some((option) => option.flag === def.flag) || GLOBAL_FLAGS.includes(def)) continue;
    flagRows.push(["--" + def.flag + (def.type === "boolean" ? "" : " <" + (def.placeholder ?? def.type) + ">"), def.description]);
  }
  if (flagRows.length) lines.push("Flags", ...columnize(flagRows), "");
  if (command.examples.length) {
    lines.push("Examples");
    for (const example of command.examples) lines.push("  $ " + SPEC.bin + " " + example);
    lines.push("");
  }
  lines.push("Request", "  " + command.method + " " + command.path + (command.auth ? "  (needs " + SPEC.env.apiKey + " or " + SPEC.bin + " auth login)" : ""), "");
  if (command.destructive) lines.push("This command is destructive. It asks first on a terminal and needs --yes otherwise.", "");
  if (command.output === "stream") lines.push("Events print as they arrive, one JSON line each, on a terminal and when piped. --json waits for the stream to end and prints one array.", "");
  lines.push("Global flags: --json --jsonl --fields --base-url --profile --timeout --verbose --dry-run (" + SPEC.bin + " help flags)");
  return lines.join("\n") + "\n";
}

function resourceHelp(resource: string): string {
  const rows = commandsOf(resource);
  const lines = [resource, "", "Usage", "  " + SPEC.bin + " " + resource + " <command> [args] [flags]", "", "Commands"];
  lines.push(...columnize(rows.map((command) => [command.name, command.summary + (command.deprecated ? " (deprecated)" : "")])));
  const first = rows.find((command) => command.examples.length);
  if (first) lines.push("", "Example", "  $ " + SPEC.bin + " " + first.examples[0]);
  lines.push("", "Run " + SPEC.bin + " " + resource + " <command> --help for arguments, flags, and examples.");
  return lines.join("\n") + "\n";
}

function rootHelp(): string {
  const lines = [SPEC.title + " CLI " + SPEC.version + (SPEC.apiVersion ? " (API " + SPEC.apiVersion + ")" : "")];
  if (SPEC.description) lines.push(SPEC.description);
  lines.push("", "Usage", "  " + SPEC.bin + " <resource> <command> [args] [flags]", "", "Resources");
  lines.push(...columnize(SPEC.resources.map((resource) => [resource.name, commandsOf(resource.name).map((command) => command.name).join(", ")])));
  lines.push("", "Built in");
  const builtins: Array<[string, string]> = [];
  if (SPEC.auth !== "none") builtins.push(["auth", "login, status, logout: store or check the API key for a profile"]);
  builtins.push(["completion", "print a shell completion script: " + SHELLS.join(", ")]);
  builtins.push(["help", "help for any command; help --json prints every command as JSON"]);
  lines.push(...columnize(builtins));
  const examples = SPEC.commands.flatMap((command) => command.examples.slice(0, 1)).slice(0, 3);
  if (examples.length) {
    lines.push("", "Examples");
    for (const example of examples) lines.push("  $ " + SPEC.bin + " " + example);
  }
  lines.push("", "Output is a table on a terminal and JSON when piped. Errors go to stderr; with --json they are one JSON line.");
  lines.push("More: " + SPEC.bin + " help flags | " + SPEC.bin + " help environment | " + SPEC.bin + " help exit-codes");
  return lines.join("\n") + "\n";
}

function topicHelp(topic: string): string {
  if (topic === "flags") {
    return ["Global flags (every command accepts these)", "", ...columnize(GLOBAL_FLAGS.filter((def) => !def.hidden).map((def) => ["--" + def.flag + (def.short ? ", -" + def.short : "") + (def.type === "boolean" ? "" : " <" + (def.placeholder ?? def.type) + ">"), def.description]))].join("\n") + "\n";
  }
  if (topic === "environment") {
    const rows: Array<[string, string]> = [];
    if (SPEC.auth !== "none") rows.push([SPEC.env.apiKey, "API key. Wins over a stored profile. Never pass keys as flags."]);
    rows.push([SPEC.env.baseUrl, "API base URL (default " + SPEC.baseUrl + "). --base-url wins over it."]);
    rows.push([SPEC.env.profile, "Profile to use when --profile is not given."]);
    rows.push([SPEC.env.configDir, "Config directory (default " + configDir() + ")."]);
    rows.push([SPEC.env.debug, "Set to 1 to log every request and response to stderr, like --verbose."]);
    rows.push(["NO_COLOR", "Disable color."]);
    rows.push(["CI", "Set by CI systems: never prompt."]);
    return ["Environment", "", ...columnize(rows), "", "Precedence: flag, then environment, then the profile in " + configPath() + ", then the spec."].join("\n") + "\n";
  }
  return ["Exit codes", "", ...columnize(EXIT_CODES.map((row) => [String(row.code) + " " + row.name, row.meaning]))].join("\n") + "\n";
}

function authHelp(): string {
  return [
    "Store, check, or remove the API key for a profile",
    "",
    "Usage",
    "  " + SPEC.bin + " auth login [--with-token] [--profile <name>] [--base-url <url>]",
    "  " + SPEC.bin + " auth status [--profile <name>]",
    "  " + SPEC.bin + " auth logout [--profile <name>]",
    "",
    "Commands",
    ...columnize([
      ["login", "Store a key, mode 600, in " + configPath() + ". Prompts with hidden input on a terminal."],
      ["status", "Show the key (masked), where it came from, and the base URL. Exit 4 when there is no key."],
      ["logout", "Remove the stored key for the profile."],
    ]),
    "",
    "Flags",
    ...columnize([
      ["--with-token", "Read the key from stdin instead of prompting."],
      ["--profile <name>", "Profile to store or read (default: default, or " + SPEC.env.profile + ")."],
      ["--base-url <url>", "login only: store a base URL with the key."],
    ]),
    "",
    "Examples",
    "  $ printf %s \"$KEY\" | " + SPEC.bin + " auth login --with-token",
    "  $ " + SPEC.bin + " auth status --json",
    "",
    "Keys are never taken as arguments: arguments end up in shell history and ps. " + SPEC.env.apiKey + " wins over a stored key.",
  ].join("\n") + "\n";
}

function completionHelp(): string {
  return [
    "Print a shell completion script",
    "",
    "Usage",
    "  " + SPEC.bin + " completion <" + SHELLS.join("|") + ">",
    "",
    "Examples",
    "  $ eval \"$(" + SPEC.bin + " completion bash)\"",
    "  $ source <(" + SPEC.bin + " completion zsh)",
    "  $ " + SPEC.bin + " completion fish | source",
    "  $ " + SPEC.bin + " completion powershell | Out-String | Invoke-Expression",
  ].join("\n") + "\n";
}

function schemaDump(command?: CliCommand): unknown {
  const describe = (row: CliCommand) => ({
    name: row.key,
    summary: row.summary,
    ...(row.description ? { description: row.description } : {}),
    usage: usageLine(row),
    method: row.method,
    path: row.path,
    output: row.output,
    destructive: row.destructive,
    deprecated: row.deprecated,
    paginated: Boolean(row.pager),
    auth: row.auth,
    args: row.options.filter((option) => option.positional).map((option) => ({ name: option.flag, type: option.type, required: true, ...(option.enum ? { enum: option.enum } : {}), ...(option.description ? { description: option.description } : {}) })),
    flags: commandFlagDefs(row).filter((def) => !def.hidden && !GLOBAL_FLAGS.includes(def)).map((def) => {
      const option = row.options.find((candidate) => candidate.flag === def.flag);
      return {
        name: def.flag,
        type: def.type,
        ...(def.array ? { repeatable: true } : {}),
        ...(def.enum ? { enum: def.enum } : {}),
        required: Boolean(option?.required),
        ...(option?.default !== undefined ? { default: option.default } : {}),
        in: option ? option.in : "cli",
        ...(option && option.in !== "body" && option.wire !== option.flag ? { wire: option.wire } : {}),
        ...(option?.bodyPath ? { body_path: option.bodyPath.join(".") } : {}),
        ...(def.description ? { description: def.description } : {}),
      };
    }),
    examples: row.examples.map((example) => SPEC.bin + " " + example),
  });
  if (command) return describe(command);
  return {
    name: SPEC.bin,
    title: SPEC.title,
    version: SPEC.version,
    api_version: SPEC.apiVersion,
    base_url: SPEC.baseUrl,
    env: SPEC.env,
    exit_codes: EXIT_CODES,
    global_flags: GLOBAL_FLAGS.filter((def) => !def.hidden).map((def) => ({ name: def.flag, type: def.type, ...(def.short ? { short: def.short } : {}), description: def.description })),
    builtins: [...(SPEC.auth !== "none" ? ["auth login", "auth status", "auth logout"] : []), "completion", "help"],
    commands: SPEC.commands.map(describe),
  };
}

// ---------------------------------------------------------------------------
// Shell completion. The scripts call back into the CLI, so they never go stale and never hit the network.
// ---------------------------------------------------------------------------

function completionScript(shell: string): string | undefined {
  const bin = SPEC.bin;
  const fn = "_" + bin.replace(/[^A-Za-z0-9_]/g, "_");
  const lines: string[] = [];
  if (shell === "bash") {
    lines.push(
      "# bash completion for " + bin + ". Load it with: eval \"$(" + bin + " completion bash)\"",
      fn + "() {",
      "  local words=(\"@{COMP_WORDS[@]:1:COMP_CWORD}\")",
      "  local IFS=$'\\n'",
      "  COMPREPLY=($(" + bin + " __complete \"@{words[@]}\" 2>/dev/null))",
      "}",
      "complete -o default -F " + fn + " " + bin,
    );
  } else if (shell === "zsh") {
    lines.push(
      "#compdef " + bin,
      "# zsh completion for " + bin + ". Load it after compinit with: source <(" + bin + " completion zsh)",
      fn + "() {",
      "  local -a candidates",
      "  candidates=(@{(f)\"$(" + bin + " __complete \"@{(@)words[2,CURRENT]}\" 2>/dev/null)\"})",
      "  compadd -a candidates",
      "}",
      "compdef " + fn + " " + bin,
    );
  } else if (shell === "fish") {
    lines.push(
      "# fish completion for " + bin + ". Load it with: " + bin + " completion fish | source",
      "function __" + fn + "_complete",
      "  set -l tokens (commandline -opc)",
      "  set -e tokens[1]",
      "  set -l current (commandline -ct)",
      "  " + bin + " __complete $tokens \"$current\" 2>/dev/null",
      "end",
      "complete -c " + bin + " -f -a '(__" + fn + "_complete)'",
    );
  } else if (shell === "powershell") {
    lines.push(
      "# PowerShell completion for " + bin + ". Load it with: " + bin + " completion powershell | Out-String | Invoke-Expression",
      "Register-ArgumentCompleter -Native -CommandName " + bin + " -ScriptBlock {",
      "  param($wordToComplete, $commandAst, $cursorPosition)",
      "  $words = @($commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.ToString() })",
      "  if ($wordToComplete -eq '') { $words += '' }",
      "  & " + bin + " __complete @words 2>$null | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }",
      "}",
    );
  } else return undefined;
  return lines.join("\n").split("@{").join("$" + "{") + "\n";
}

function completeWords(words: string[]): string[] {
  const partial = words.length ? words[words.length - 1] ?? "" : "";
  const before = words.slice(0, -1);
  const positions: string[] = [];
  let pendingFlag: string | undefined;
  for (const token of before) {
    if (pendingFlag !== undefined) {
      pendingFlag = undefined;
      continue;
    }
    if (token.startsWith("--")) {
      const name = token.slice(2);
      if (name.includes("=")) continue;
      const known = GLOBAL_FLAGS.find((def) => def.flag === name) ?? SPEC.commands.flatMap(commandFlagDefs).find((def) => def.flag === name);
      if (known && known.type !== "boolean") pendingFlag = name;
      continue;
    }
    if (token.startsWith("-")) continue;
    positions.push(token);
  }
  const command = positions.length >= 2 ? findCommand(positions[0]!, positions[1]!).command : undefined;
  const lastFlag = before.length ? before[before.length - 1] ?? "" : "";
  let candidates: string[] = [];
  if (pendingFlag !== undefined && lastFlag === "--" + pendingFlag) {
    const defs = command ? commandFlagDefs(command) : GLOBAL_FLAGS;
    const def = defs.find((candidate) => candidate.flag === pendingFlag);
    candidates = def?.enum ?? (def?.flag === "profile" ? Object.keys(safeConfig().profiles) : []);
  } else if (partial.startsWith("-")) {
    const defs = command ? commandFlagDefs(command) : GLOBAL_FLAGS;
    candidates = defs.filter((def) => !def.hidden).map((def) => "--" + def.flag);
  } else if (positions.length === 0) {
    candidates = [...resourceNames(), ...(SPEC.auth !== "none" ? ["auth"] : []), "completion", "help"];
  } else if (positions.length === 1) {
    const first = positions[0]!;
    if (first === "help") candidates = [...resourceNames(), ...HELP_TOPICS];
    else if (first === "auth") candidates = ["login", "status", "logout"];
    else if (first === "completion") candidates = SHELLS;
    else candidates = commandsOf(first).map((row) => row.name);
  } else if (positions.length === 2 && positions[0] === "help") {
    candidates = commandsOf(positions[1]!).map((row) => row.name);
  }
  return [...new Set(candidates.filter((candidate) => candidate.startsWith(partial)))].sort();
}

function safeConfig(): ConfigFile {
  try {
    return readConfig();
  } catch {
    return { profiles: {} };
  }
}

// ---------------------------------------------------------------------------
// auth: login, status, logout
// ---------------------------------------------------------------------------

function readSecretFromTty(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    err(prompt);
    let value = "";
    const finish = (error?: Error) => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      err("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: Buffer | string) => {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "\u0003") return finish(new CliFailure(EXIT.interrupted, "interrupted", "interrupted"));
        // Raw mode turns Ctrl-D into a character; it means "no more input", never part of a key.
        if (ch === "\u0004") return finish(new CliFailure(EXIT.usage, "cancelled", "cancelled; no key was stored"));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
    stdin.resume();
  });
}

async function runAuth(state: RunState, sub: string | undefined, parsed: ParsedArgs, nonInteractive: boolean): Promise<number> {
  if (SPEC.auth === "none") throw usageFailure("unknown_command", ["this API declares no authentication, so there is nothing to log in to"]);
  const config = readConfig();
  const profile = profileName(parsed, config);
  if (parsed.positionals.length) {
    // Never echo the argument: it is most likely the key itself, and it is now in shell history.
    throw usageFailure("invalid_value", ["auth " + (sub ?? "") + " takes no arguments; keys are never taken as arguments"], SPEC.bin + " auth login --with-token < key.txt", ["printf %s \"$KEY\" | " + SPEC.bin + " auth login --with-token"]);
  }
  if (sub === "login") {
    let key: string;
    if (flagOn(parsed, "with-token") || !process.stdin.isTTY) {
      try {
        key = cliFs.readFileSync(0, "utf8").trim();
      } catch (error) {
        throw usageFailure("missing_argument", ["could not read the API key from stdin: " + (error instanceof Error ? error.message : String(error))], SPEC.bin + " auth login --with-token < key.txt");
      }
    } else if (nonInteractive) {
      throw usageFailure("action_required", ["cannot prompt for the API key here"], SPEC.bin + " auth login --with-token < key.txt", ["printf %s \"$KEY\" | " + SPEC.bin + " auth login --with-token"]);
    } else {
      key = (await readSecretFromTty("Paste the " + SPEC.title + " API key (input hidden): ")).trim();
    }
    if (!key) throw usageFailure("missing_argument", ["no API key was given"], SPEC.bin + " auth login --with-token < key.txt");
    if (/\s/.test(key)) throw usageFailure("invalid_value", ["the API key contains a space or a line break; give exactly one key"], SPEC.bin + " auth login --with-token < key.txt");
    const entry = { ...(config.profiles[profile] ?? {}), api_key: key };
    const baseUrl = flagText(parsed, "base-url");
    if (baseUrl) {
      try {
        new URL(baseUrl);
      } catch {
        throw usageFailure("invalid_value", ["--base-url " + JSON.stringify(baseUrl) + " is not a URL"]);
      }
      Object.assign(entry, { base_url: baseUrl });
    }
    const file = writeConfig({ ...config, profiles: { ...config.profiles, [profile]: entry } });
    if (state.machine) out(JSON.stringify({ profile, key: redactSecret(key), config: file }) + "\n");
    else err("Stored the key (" + redactSecret(key) + ") for profile " + profile + " in " + file + " (mode 600).\n");
    if (env(SPEC.env.apiKey) && !state.machine) err("Note: " + SPEC.env.apiKey + " is set and wins over the stored key.\n");
    return EXIT.ok;
  }
  if (sub === "status") {
    const target = resolveTarget(parsed);
    const payload = { profile: target.profile, key: target.key ? redactSecret(target.key) : null, key_source: target.keySource, base_url: redactUrl(target.baseUrl), base_url_source: target.baseUrlSource, config: configPath() };
    if (state.machine) out(JSON.stringify(payload) + "\n");
    else out(renderObject(state, payload));
    if (!target.key) {
      if (!state.machine) err("No API key. Set " + SPEC.env.apiKey + " or run " + SPEC.bin + " auth login.\n");
      return EXIT.auth;
    }
    return EXIT.ok;
  }
  if (sub === "logout") {
    const entry = { ...(config.profiles[profile] ?? {}) };
    const had = Boolean(entry.api_key);
    delete entry.api_key;
    const profiles = { ...config.profiles };
    if (Object.keys(entry).length) profiles[profile] = entry;
    else delete profiles[profile];
    const file = writeConfig({ ...config, profiles });
    if (state.machine) out(JSON.stringify({ profile, removed: had, config: file }) + "\n");
    else err((had ? "Removed the stored key for profile " : "No stored key for profile ") + profile + ".\n");
    return EXIT.ok;
  }
  throw usageFailure("unknown_command", [sub ? "unknown auth command '" + sub + "'." + suggestion(sub, ["login", "status", "logout"]) : "auth needs a command: login, status, or logout"], SPEC.bin + " auth <login|status|logout>");
}

// ---------------------------------------------------------------------------
// Confirmation for destructive commands
// ---------------------------------------------------------------------------

/** "yes", "no", or "interrupted". Ctrl-D (end of input) is a no; Ctrl-C is interrupted, never a crash by signal. */
function askYesNo(question: string): Promise<"yes" | "no" | "interrupted"> {
  return new Promise((resolve) => {
    err(question);
    let answer = "";
    const finish = (result: "yes" | "no" | "interrupted") => {
      process.stdin.removeListener("data", onData);
      process.stdin.removeListener("end", onEnd);
      process.removeListener("SIGINT", onInterrupt);
      process.stdin.pause();
      if (result !== "yes" && !answer.includes("\n")) err("\n");
      resolve(result);
    };
    const onData = (chunk: Buffer | string) => {
      answer += String(chunk);
      if (answer.includes("\n")) finish(/^y(es)?$/i.test(answer.trim()) ? "yes" : "no");
    };
    const onEnd = () => finish("no");
    const onInterrupt = () => finish("interrupted");
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", onData);
    process.stdin.once("end", onEnd);
    process.once("SIGINT", onInterrupt);
    process.stdin.resume();
  });
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const words = leadingWords(argv);
  const [typedFirst, second] = words;
  const first = resourceFor(typedFirst);
  const known = first !== undefined && SPEC.resources.some((resource) => resource.name === first);
  const lookup = known && second !== undefined ? findCommand(first, second) : {};
  const command = lookup.command;
  const defs = command ? commandFlagDefs(command) : first === "auth" ? [...GLOBAL_FLAGS, { flag: "with-token", type: "boolean" as const, description: "Read the API key from stdin." }] : GLOBAL_FLAGS;
  const wordCount = first === "help" || first === "__complete" ? words.length : command || first === "auth" || first === "completion" ? Math.min(2, words.length) : words.length;
  const parsed = parseArgv(argv, defs, wordCount);
  const modeFlags = (["json", "jsonl", "human"] as const).filter((flag) => flagOn(parsed, flag));
  if (modeFlags.length > 1) parsed.problems.push("--" + modeFlags.join(" and --") + " cannot be combined; pick one output");
  const explicitMode: OutputMode | undefined = modeFlags[0];
  const colorAllowed = !env("NO_COLOR") && process.env.TERM !== "dumb" && !flagOn(parsed, "no-color");
  const mode: OutputMode = explicitMode ?? (process.stdout.isTTY ? "human" : "json");
  const state: RunState = {
    mode,
    machine: mode !== "human",
    color: mode === "human" && Boolean(process.stdout.isTTY) && colorAllowed,
    errColor: mode === "human" && Boolean(process.stderr.isTTY) && colorAllowed,
    verbose: flagOn(parsed, "verbose") || flagOn(parsed, "debug") || /^(1|true|api)$/i.test(env(SPEC.env.debug) ?? ""),
    dryRun: flagOn(parsed, "dry-run"),
    interrupted: false,
    ...(command ? { command } : {}),
  };
  const nonInteractive = flagOn(parsed, "no-input") || !process.stdin.isTTY || Boolean(env("CI")) || detectAgent() !== undefined;
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(EXIT.ok);
  });
  let input: CallInput | undefined;
  let baseUrl: string | undefined;
  try {
    if (first === "__complete") {
      out(completeWords(argv.slice(1)).join("\n") + "\n");
      return EXIT.ok;
    }
    if (flagOn(parsed, "version") && !command) {
      out(state.mode === "json" && explicitMode ? JSON.stringify({ version: SPEC.version, api_version: SPEC.apiVersion }) + "\n" : SPEC.version + "\n");
      return EXIT.ok;
    }
    const wantsHelp = flagOn(parsed, "help") || first === "help";
    if (wantsHelp) {
      const topic = first === "help" ? parsed.words.slice(1) : parsed.words;
      const asJson = explicitMode === "json" || explicitMode === "jsonl";
      if (!topic.length || (topic.length === 1 && topic[0] === "help")) {
        out(asJson ? JSON.stringify(schemaDump()) + "\n" : rootHelp());
        return EXIT.ok;
      }
      const [typedTopic, topicCommand] = topic;
      const topicResource = HELP_TOPICS.includes(typedTopic!) ? typedTopic : resourceFor(typedTopic);
      if (topic.length === 1 && HELP_TOPICS.includes(topicResource!)) {
        out(asJson && topicResource === "exit-codes" ? JSON.stringify(EXIT_CODES) + "\n" : topicHelp(topicResource!));
        return EXIT.ok;
      }
      if (topicResource === "auth" && SPEC.auth !== "none") {
        out(authHelp());
        return EXIT.ok;
      }
      if (topicResource === "completion") {
        out(completionHelp());
        return EXIT.ok;
      }
      if (!SPEC.resources.some((resource) => resource.name === topicResource)) {
        throw usageFailure("unknown_command", ["no help for '" + topic.join(" ") + "'." + suggestion(topicResource ?? "", [...resourceNames(), ...HELP_TOPICS])], SPEC.bin + " help [resource] [command]");
      }
      if (topicCommand === undefined) {
        out(asJson ? JSON.stringify(commandsOf(topicResource!).map((row) => schemaDump(row))) + "\n" : resourceHelp(topicResource!));
        return EXIT.ok;
      }
      const found = findCommand(topicResource!, topicCommand).command;
      if (!found) throw usageFailure("unknown_command", ["unknown command '" + topicCommand + "' for '" + topicResource + "'." + suggestion(topicCommand, commandsOf(topicResource!).map((row) => row.name))], SPEC.bin + " " + topicResource + " <command>");
      out(asJson ? JSON.stringify(schemaDump(found)) + "\n" : commandHelp(found));
      return EXIT.ok;
    }
    if (first === undefined) {
      if (parsed.problems.length) throw usageFailure("unknown_flag", parsed.problems, SPEC.bin + " <resource> <command> [flags]");
      out(rootHelp());
      return EXIT.ok;
    }
    if (first === "completion") {
      const script = second ? completionScript(second) : undefined;
      if (!script) throw usageFailure("invalid_value", [second ? "unknown shell '" + second + "'." + suggestion(second, SHELLS) : "completion needs a shell"], SPEC.bin + " completion <" + SHELLS.join("|") + ">");
      out(script);
      return EXIT.ok;
    }
    if (first === "auth") {
      if (parsed.problems.length) throw usageFailure("unknown_flag", parsed.problems, SPEC.bin + " auth <login|status|logout>");
      return await runAuth(state, second, parsed, nonInteractive);
    }
    if (!known) {
      const candidates = [...resourceNames(), "auth", "completion", "help"];
      throw usageFailure("unknown_command", ["unknown command '" + first + "'." + suggestion(first, candidates)], SPEC.bin + " <resource> <command> [flags]", [SPEC.bin + " --help"]);
    }
    if (second === undefined) {
      if (parsed.problems.length) throw usageFailure("unknown_flag", parsed.problems, SPEC.bin + " " + first + " <command>");
      out(resourceHelp(first));
      return EXIT.ok;
    }
    if (!command) {
      throw usageFailure("unknown_command", ["unknown command '" + second + "' for '" + first + "'." + suggestion(second, commandsOf(first).map((row) => row.name))], SPEC.bin + " " + first + " <command>", [SPEC.bin + " " + first + " --help"]);
    }
    if (lookup.alias && !state.machine) err("note: '" + first + " " + lookup.alias + "' is now '" + command.key + "'\n");
    if (command.deprecated && !state.machine) err("note: " + command.key + " is deprecated\n");
    // --limit and --all exist only where the SDK can walk pages; say why instead of "unknown flag".
    const problems = parsed.problems.map((problem) => (!command.pager && command.output === "list" && /^unknown flag --(limit|all)\b/.test(problem)
      ? problem.replace(/^unknown flag (--\w+).*$/, "$1 works only on paged lists; this list returns every row in one response. Use --fields, or pipe to jq to cut it")
      : problem));
    input = buildInput(command, parsed, problems);
    const limitRaw = flagValue(parsed, "limit");
    const limit = typeof limitRaw === "string" ? Number(limitRaw) : undefined;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) problems.push("--limit must be a positive integer, got " + JSON.stringify(limitRaw));
    if (limit !== undefined && flagOn(parsed, "all")) problems.push("--limit and --all cannot be combined");
    const timeoutRaw = flagText(parsed, "timeout");
    const timeout = timeoutRaw === undefined ? undefined : Number(timeoutRaw);
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0)) problems.push("--timeout must be a positive number of seconds, got " + JSON.stringify(timeoutRaw));
    const retriesRaw = flagText(parsed, "max-retries");
    const maxRetries = retriesRaw === undefined ? undefined : Number(retriesRaw);
    if (maxRetries !== undefined && (!Number.isInteger(maxRetries) || maxRetries < 0)) problems.push("--max-retries must be a whole number, got " + JSON.stringify(retriesRaw));
    const fieldsRaw = flagText(parsed, "fields");
    const fields = fieldsRaw === undefined ? undefined : fieldsRaw.split(",").map((field) => field.trim()).filter(Boolean);
    if (problems.length) {
      throw usageFailure(problems.some((problem) => problem.startsWith("unknown flag")) ? "unknown_flag" : problems.some((problem) => problem.startsWith("missing")) ? "missing_argument" : "invalid_value", problems, usageLine(command), [SPEC.bin + " " + command.key + " --help"]);
    }
    if (command.destructive && !state.dryRun && !flagOn(parsed, "yes")) {
      const target = (input.path.length ? " " + input.path.map(String).join(" ") : "");
      if (nonInteractive) {
        throw new CliFailure(EXIT.usage, "confirmation_required", command.key + target + " is destructive; pass --yes to confirm", { next: [SPEC.bin + " " + command.key + target + " --yes"] });
      }
      const answer = await askYesNo(command.summary + ": " + command.key + target + ". This cannot be undone. Continue? [y/N] ");
      if (answer === "interrupted") {
        err("Interrupted. Nothing was sent.\n");
        return EXIT.interrupted;
      }
      if (answer === "no") {
        err("Cancelled. Nothing was sent.\n");
        return EXIT.usage;
      }
    }
    const target = resolveTarget(parsed);
    baseUrl = target.baseUrl;
    if (state.verbose) {
      err(errStyle(state, "2", "* base url " + redactUrl(target.baseUrl) + " (from " + target.baseUrlSource + ")") + "\n");
      if (SPEC.auth !== "none") err(errStyle(state, "2", "* api key " + (target.key ? redactSecret(target.key) : "none") + " (from " + target.keySource + ")") + "\n");
    }
    if (command.auth && !target.key && !state.dryRun) {
      throw new CliFailure(EXIT.auth, "missing_credential", "no API key for " + command.key, { hint: "set " + SPEC.env.apiKey + " or run " + SPEC.bin + " auth login", next: [SPEC.bin + " auth login", SPEC.bin + " auth status"] });
    }
    // A dry run with no key still shows the whole request: the SDK gets a placeholder (printed as ****)
    // so it does not refuse before the plan, and the plan says the real call needs a key.
    const placeholder = command.auth && !target.key && state.dryRun;
    if (placeholder) state.planNote = "no API key is set; the credential shown is a placeholder. The real call needs " + SPEC.env.apiKey + " or " + SPEC.bin + " auth login.";
    const agent = detectAgent();
    const init: ClientInit = {
      baseUrl: target.baseUrl,
      ...(target.key ? { token: target.key } : placeholder ? { token: "placeholder" } : {}),
      ...(timeout !== undefined ? { timeout: Math.round(timeout * 1000) } : {}),
      ...(state.dryRun ? { maxRetries: 0 } : maxRetries !== undefined ? { maxRetries } : {}),
      headers: { "user-agent": SPEC.bin + "-cli/" + SPEC.version + " node/" + process.versions.node + (agent ? " agent/" + agent : "") },
      fetch: wrapFetch(state),
    };
    const client = newClient(init);
    const controller = new AbortController();
    input.opts.signal = controller.signal;
    const onSignal = () => {
      if (state.interrupted) process.exit(EXIT.interrupted);
      state.interrupted = true;
      controller.abort();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
      const walk = command.pager && (limit !== undefined || flagOn(parsed, "all"));
      const pager = PAGERS[command.key];
      if (walk && pager) {
        const rows: unknown[] = [];
        let complete = true;
        state.rowsFetched = 0;
        for await (const row of pager(client, input)) {
          rows.push(row);
          state.rowsFetched = rows.length;
          if (state.mode === "jsonl") out(JSON.stringify(projectResult(command, row, fields)) + "\n");
          if (limit !== undefined && rows.length >= limit) {
            complete = false;
            break;
          }
        }
        if (state.mode !== "human") warnUnmatchedFields(state, command, rows, fields);
        if (state.mode === "json") out(JSON.stringify({ data: projectResult(command, rows, fields), complete }) + "\n");
        else if (state.mode === "human") {
          printResult(state, { ...command, rowsPath: undefined, pager: undefined }, rows, fields);
          if (!complete) err(errStyle(state, "2", "Stopped at --limit " + limit + ". Use --all for every row.") + "\n");
        }
        return EXIT.ok;
      }
      const stream = STREAMS[command.key];
      if (stream && explicitMode !== "json") {
        // One line per event, flushed on arrival, on a terminal and when piped: a stream that never ends
        // still shows its first event. Only an explicit --json waits for the end to print one array.
        state.rowsFetched = 0;
        for await (const event of stream(client, input)) {
          state.rowsFetched += 1;
          out(JSON.stringify(projectResult(command, event, fields)) + "\n");
        }
        return EXIT.ok;
      }
      const call = CALLS[command.key];
      if (!call) throw new CliFailure(EXIT.failure, "internal", "no SDK call for " + command.key);
      const result = await call(client, input);
      printResult(state, command, result, fields);
      return EXIT.ok;
    } finally {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
    }
  } catch (error) {
    if (state.planned || causeOf(error) instanceof DryRunStop) {
      if (state.planned) {
        if (state.mode === "human") {
          out(state.planned.method + " " + state.planned.url + "\n");
          for (const [name, value] of Object.entries(state.planned.headers)) out(name + ": " + value + "\n");
          if (state.planned.body !== undefined) out("\n" + (typeof state.planned.body === "string" ? state.planned.body : JSON.stringify(state.planned.body, null, 2)) + "\n");
          if (state.planNote) err("note: " + state.planNote + "\n");
          err("Dry run: nothing was sent.\n");
        } else out(JSON.stringify(state.planNote ? { ...state.planned, note: state.planNote } : state.planned) + "\n");
        return EXIT.ok;
      }
    }
    const failure = toFailure(error, state, input, baseUrl);
    printFailure(state, failure);
    return failure.exit;
  }
}

function isEntry(): boolean {
  try {
    const script = process.argv[1];
    return Boolean(script) && cliUrl.fileURLToPath(import.meta.url) === cliFs.realpathSync(script as string);
  } catch {
    return false;
  }
}

if (isEntry()) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
`;
