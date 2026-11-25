/**
 * The CLI entry's runtime setup, and the only reader of process.env, process.argv and process.stdin
 * for it. Everything after this gets a RuntimeContext instead.
 *
 * In order: take the runtime flags out of argv (a token on argv is refused), read the env file only
 * when one is named, read the project file lightly for its token env names and for secrets written
 * into it, build the allowlisted env view, register every secret it holds in the credential store,
 * take a token from stdin or a named variable, and refuse a token that would go over plain http.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { inlineTokenMessage, scanProject } from "./config-scan.js";
import { createRuntimeContext, DEFAULT_ENDPOINTS, type RuntimeContext } from "./context.js";
import { CredentialRefused, GITHUB_TOKEN_NAMES, isLoopbackHost } from "./credentials.js";
import { isNeverEnvName, parseEnvFile } from "./env.js";

export interface RuntimeFlags {
  /** --env-file <path> */
  envFile?: string;
  /** --pass-env <NAME>, repeatable. */
  passEnv: string[];
  /** --allow-private-hosts */
  allowPrivateHosts: boolean;
  /** --cache-dir <path> */
  cacheDir?: string;
  /** --token-env <NAME> */
  tokenEnv?: string;
  /** --token-stdin */
  tokenStdin: boolean;
  /** --explain-env: print allowed and dropped names (never values), exit 0. */
  explainEnv: boolean;
}

/** A runtime flag used wrong: a missing value or a name that is not an env name. Exit 2. */
export class RuntimeFlagError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeFlagError";
  }
}

const VALUE_FLAGS = ["--env-file", "--pass-env", "--cache-dir", "--token-env"] as const;
const BOOLEAN_FLAGS = ["--allow-private-hosts", "--token-stdin", "--explain-env"] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];
type BooleanFlag = (typeof BOOLEAN_FLAGS)[number];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const ARGV_TOKEN = "a token on the command line is visible to every process on this machine and lands in shell history; pass --token-env <NAME> (the name of an environment variable that holds it) or --token-stdin";

function checkedEnvName(flag: string, value: string): string {
  if (!ENV_NAME.test(value)) throw new RuntimeFlagError(`${flag} ${JSON.stringify(value)}: expected an environment variable name (letters, digits and _)`);
  if (isNeverEnvName(value)) throw new RuntimeFlagError(`refused: ${flag} ${value}: ${value} is never read or passed to a child process, because it can make a child load code the user did not name`);
  return value;
}

/** Removes the runtime flags from argv. Throws CredentialRefused("argv-token") when argv holds --token or --token=<v>.
 *  Arguments after a bare `--` belong to the customer's command (record, import) and are kept as they are. */
export function extractRuntimeFlags(argv: readonly string[]): { flags: RuntimeFlags; argv: string[] } {
  const flags: RuntimeFlags = { passEnv: [], allowPrivateHosts: false, tokenStdin: false, explainEnv: false };
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]!;
    if (item === "--") {
      out.push(...argv.slice(i));
      break;
    }
    if (item === "--token" || item.startsWith("--token=")) throw new CredentialRefused("argv-token", ARGV_TOKEN);
    if ((BOOLEAN_FLAGS as readonly string[]).includes(item)) {
      const flag = item as BooleanFlag;
      if (flag === "--allow-private-hosts") flags.allowPrivateHosts = true;
      else if (flag === "--token-stdin") flags.tokenStdin = true;
      else flags.explainEnv = true;
      continue;
    }
    const eq = item.indexOf("=");
    const name = eq > 0 ? item.slice(0, eq) : item;
    if (!(VALUE_FLAGS as readonly string[]).includes(name)) {
      out.push(item);
      continue;
    }
    let value: string | undefined;
    if (eq > 0) value = item.slice(eq + 1);
    else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || value === "" || value.startsWith("--")) throw new RuntimeFlagError(`${name} needs a value`);
    const flag = name as ValueFlag;
    if (flag === "--env-file") flags.envFile = value;
    else if (flag === "--cache-dir") flags.cacheDir = value;
    else if (flag === "--pass-env") flags.passEnv.push(checkedEnvName(flag, value));
    else flags.tokenEnv = checkedEnvName(flag, value);
  }
  if (flags.tokenEnv && flags.tokenStdin) throw new RuntimeFlagError("--token-env and --token-stdin name two tokens; pass one");
  return { flags, argv: out };
}

export interface Bootstrap {
  runtime: RuntimeContext;
  argv: string[];
  /** Set when bootstrap already answered (--explain-env) or refused: the process exits with it and runs no command. */
  exit?: number;
  /** The runtime flags taken out of argv. */
  flags: RuntimeFlags;
}

/** Names whose value is a secret: the ones that end like a credential, plus the project's own token names. */
const SECRET_NAME = /(TOKEN|KEY|SECRET|PASSWORD)$/;
/** Commands that run with a secret written in the project file: they only print, or they write the file anew. */
const NO_SCAN_COMMANDS = new Set(["help", "--help", "-h", "version", "--version", "-V", "init"]);
/** Flags whose value is a URL a legacy command sends the token to. */
const URL_FLAGS = ["--base-url", "--against", "--server", "--url", "--api-base-url"];

function flagValues(argv: readonly string[], names: readonly string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]!;
    if (item === "--") break;
    for (const name of names) {
      if (item === name && argv[i + 1] !== undefined) values.push(argv[i + 1]!);
      else if (item.startsWith(`${name}=`)) values.push(item.slice(name.length + 1));
    }
  }
  return values;
}

/** argv with `--token <value>` added in memory, before a bare `--` (legacy commands read arg("--token")). */
function withToken(argv: readonly string[], value: string): string[] {
  const split = argv.indexOf("--");
  return split === -1 ? [...argv, "--token", value] : [...argv.slice(0, split), "--token", value, ...argv.slice(split)];
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

/** The origin GitHub tokens are bound to: GITHUB_API_URL on an Actions runner (from the process, never an env file), else the public API. */
function githubOrigin(runtime: RuntimeContext): string {
  const env = runtime.env;
  const fromProcess = (name: string): string | undefined => (env.source(name) === "process" ? env.get(name) : undefined);
  const api = fromProcess("GITHUB_API_URL");
  if (fromProcess("GITHUB_ACTIONS") === "true" && api) {
    try {
      const url = new URL(api);
      if (url.protocol === "https:") return url.origin;
    } catch {
      // not a URL: fall back to the public API
    }
  }
  return new URL(DEFAULT_ENDPOINTS.githubApi).origin;
}

/** A credential that a legacy command might send to `url`: one not bound yet, or bound to that origin. */
function credentialFor(runtime: RuntimeContext, names: readonly string[], url: URL): string | undefined {
  return names.find((name) => {
    const credential = runtime.creds.get(name);
    return credential !== undefined && (credential.origins.length === 0 || credential.origins.includes(url.origin));
  });
}

/** The context dispatch builds when it is not handed one (library callers and PR 1 tests): the process env, no flags. */
export function defaultRuntime(proc: NodeJS.Process = process): RuntimeContext {
  return createRuntimeContext({ cwd: proc.cwd(), processEnv: proc.env });
}

/** The only reader of process.env, process.argv and process.stdin for runtime setup. Steps are in design section 5.1. */
export async function bootstrapRuntime(rawArgv: readonly string[], proc: NodeJS.Process = process): Promise<Bootstrap> {
  const cwd = proc.cwd();
  const emptyFlags: RuntimeFlags = { passEnv: [], allowPrivateHosts: false, tokenStdin: false, explainEnv: false };
  const refuseStart = (message: string, flags: RuntimeFlags = emptyFlags, exit = 2): Bootstrap => {
    proc.stderr.write(`${message.trimEnd()}\n`);
    return { runtime: createRuntimeContext({ cwd }), argv: [], exit, flags };
  };

  // 1. Runtime flags. A token on argv is refused before anything reads it.
  let extracted: { flags: RuntimeFlags; argv: string[] };
  try {
    extracted = extractRuntimeFlags(rawArgv);
  } catch (error) {
    if (error instanceof CredentialRefused || error instanceof RuntimeFlagError) return refuseStart(error.message);
    throw error;
  }
  const { flags } = extracted;
  let argv = extracted.argv;

  // 2. The env file, only when one is named. A name that can load code is refused even from it.
  if (flags.envFile !== undefined) {
    let text: string;
    try {
      text = readFileSync(resolve(cwd, flags.envFile), "utf8");
    } catch (error) {
      return refuseStart(`--env-file ${flags.envFile}: ${error instanceof Error ? error.message : String(error)}`, flags);
    }
    const refused = parseEnvFile(text).refused;
    if (refused.length) {
      return refuseStart(
        refused.map((item) => (item.why === "never" ? `${flags.envFile}: ${item.name} cannot be set from an env file` : `${flags.envFile}: ${item.name} is not a KEY=value line`)).join("\n"),
        flags,
      );
    }
  }

  // 3 and 4. The project file: its token env names, and any secret written into it.
  const initCwd = proc.env.INIT_CWD;
  const dirs = initCwd && isAbsolute(initCwd) && resolve(initCwd) !== resolve(cwd) ? [initCwd] : [];
  const config = flagValues(argv, ["--config"])[0];
  const scan = scanProject(cwd, { dirs, ...(config ? { config } : {}) });
  const command = argv[0];
  const printsOnly = command === undefined || NO_SCAN_COMMANDS.has(command) || argv.includes("--help") || argv.includes("-h");
  if (scan.inline.length && !printsOnly) return refuseStart(scan.inline.map((item) => inlineTokenMessage(item, cwd)).join("\n"), flags);

  // 5 and 8. The env view and the context. The name given to --token-env joins the allowlist.
  const projectNames = scan.tokenEnvNames.filter((name) => !isNeverEnvName(name));
  const runtime = createRuntimeContext({
    cwd,
    processEnv: proc.env,
    ...(flags.envFile !== undefined ? { envFile: flags.envFile } : {}),
    passEnv: [...flags.passEnv, ...(flags.tokenEnv ? [flags.tokenEnv] : [])],
    projectNames,
    allowPrivateHosts: flags.allowPrivateHosts,
    ...(flags.cacheDir !== undefined ? { cacheDir: flags.cacheDir } : {}),
  });

  // 6. Every secret the view holds goes into the store; GitHub tokens are bound to the GitHub API.
  const github = githubOrigin(runtime);
  const secretNames: string[] = [];
  for (const name of runtime.env.names()) {
    if (!SECRET_NAME.test(name) && !projectNames.includes(name) && name !== flags.tokenEnv) continue;
    const value = runtime.env.get(name);
    if (!value) continue;
    runtime.creds.add(name, value, { from: runtime.env.source(name) === "env-file" ? "env-file" : "env", ...(GITHUB_TOKEN_NAMES.includes(name) ? { origins: [github] } : {}) });
    secretNames.push(name);
  }

  // 7. A token from stdin or from a named variable reaches legacy commands as --token, in memory only.
  if (flags.tokenStdin) {
    const value = (await readAll(proc.stdin)).trim();
    if (!value) return refuseStart("--token-stdin: stdin held no token", flags);
    runtime.creds.add("stdin", value, { from: "stdin" });
    secretNames.push("stdin");
    argv = withToken(argv, value);
  } else if (flags.tokenEnv) {
    const value = runtime.env.get(flags.tokenEnv);
    if (!value) return refuseStart(`--token-env ${flags.tokenEnv}: ${flags.tokenEnv} is not set`, flags);
    argv = withToken(argv, value);
  }

  // 9. --explain-env answers with names only.
  if (flags.explainEnv) {
    const allowed = runtime.env.names();
    const dropped = runtime.env.dropped();
    proc.stdout.write(
      [
        `Allowed (${allowed.length}): ${allowed.join(" ") || "none"}`,
        `Dropped (${dropped.length}): ${dropped.join(" ") || "none"}`,
        "Values are never printed. --pass-env <NAME> lets one more name through; names that can load code (NODE_OPTIONS, PYTHONPATH and the like) never pass.",
        "",
      ].join("\n"),
    );
    return { runtime, argv, exit: 0, flags };
  }

  // A token over plain http to a host that is not loopback is refused before any request.
  if (secretNames.length) {
    for (const raw of flagValues(argv, URL_FLAGS)) {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        continue;
      }
      if (url.protocol !== "http:" || isLoopbackHost(url.hostname)) continue;
      if (credentialFor(runtime, secretNames, url)) return refuseStart(`refused: a token over plain http to ${url.host}; use https or a loopback address`, flags);
    }
  }

  return { runtime, argv, flags };
}
