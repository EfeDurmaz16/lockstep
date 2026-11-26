// Helpers shared by the CLI criteria: run the subject's real CLI binary as a child process against the
// recording server (piped, under a pseudo-terminal through script(1), or with a signal mid-request),
// collect exit code, stdout, stderr and every request it caused, and build argv from a manifest
// binding. Nothing here names an operation; criteria pass roles and bindings.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { constants as osConstants } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { startRecordingServer, type CallArgs, type Exchange, type OpBinding, type Script, type Step } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import type { RunContext } from "../../core/criterion.js";
import { listFiles } from "../../core/paths.js";
import { allowlistedEnv } from "../../core/proc.js";
import { readIr, setPath, type IrOperation, type RoleBinding, type RoleName } from "../../core/roles.js";
import { deref, specOperation, type SpecOperation } from "../../core/spec.js";
import { parseOperationKey } from "../../../src/match/key.js";
import type { Subject } from "../../core/types.js";

export type CliBinding = Extract<OpBinding, { kind: "cli" }>;

export const CANARY = "bench-canary-cli-0";

export interface CliTarget {
  /** argv[0] and the args before the CLI's own (node and the entry for a JS CLI). */
  command: string;
  prefix: string[];
  bin: string;
  baseUrlEnv?: string;
  credentialEnv?: string;
  /**
   * Fixed variables the subject needs to reach the recording server at all (an exemplar's host.json
   * client.options.env: gh's GH_HOST and GH_REPO). Applied before the base URL and credential.
   */
  env: Record<string, string>;
  /** An exemplar: every non-local request goes to a dead proxy unless the subject's env says otherwise. */
  noEgress: boolean;
}

/** How to start the subject's CLI, from its load spec (entry plus env names). */
export function cliTarget(ctx: RunContext): CliTarget | undefined {
  let spec;
  try {
    spec = (ctx as OwnedRunContext).loadSpec("cli");
  } catch {
    return undefined;
  }
  const options = (spec.client?.options ?? {}) as Record<string, unknown>;
  const entry = spec.entry;
  const js = /\.(c|m)?js$/.test(entry);
  const fixed = options.env && typeof options.env === "object" ? Object.fromEntries(Object.entries(options.env as Record<string, unknown>).filter((pair): pair is [string, string] => typeof pair[1] === "string")) : {};
  return {
    command: js ? process.execPath : entry,
    prefix: js ? [entry] : [],
    bin: ctx.subject.manifest?.packages.cli?.bin ?? entry.split("/").pop()!.replace(/\.(c|m)?js$/, ""),
    ...(typeof options.baseUrlEnv === "string" ? { baseUrlEnv: options.baseUrlEnv } : {}),
    ...(typeof options.credentialEnv === "string" ? { credentialEnv: options.credentialEnv } : {}),
    env: fixed,
    noEgress: ctx.subject.kind === "exemplar",
  };
}

/**
 * Exemplar CLIs run with every non-local HTTP(S) request sent to a dead proxy (the same values as
 * calibrate/exemplars.ts NO_EGRESS), so a CLI that ignores the base URL fails locally instead of
 * calling the real API with a canary key.
 */
const NO_EGRESS_ENV: Record<string, string> = {
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  ALL_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost,::1",
  NODE_USE_ENV_PROXY: "1",
};

/**
 * A request a CLI sent through a proxy (gh behind HTTP_PROXY) arrives in absolute form
 * ("GET http://api.github.localhost/repos/..."). The criteria read origin-form paths, so the
 * authority is cut off here; the request is otherwise as sent.
 */
export function originForm(wire: Exchange[]): Exchange[] {
  return wire.map((exchange) => {
    const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(exchange.request.path);
    if (!match) return exchange;
    const path = exchange.request.path.slice(match[0].length) || "/";
    return { ...exchange, request: { ...exchange.request, path } };
  });
}

export function hasCli(subject: Subject): boolean {
  return Boolean(subject.manifest?.packages.cli || subject.hosts?.cli);
}

/**
 * Why `auth login` must not run on this subject, when it must not: a CLI that stores its key in the
 * OS keychain (gh) would write the real user's keychain, whatever HOME says. The exemplar's host.json
 * says so (client.options.authStore "os-keychain"); its auth-login parts are then not measured.
 */
export function authLoginBlocked(ctx: RunContext): string | undefined {
  let spec;
  try {
    spec = (ctx as OwnedRunContext).loadSpec("cli");
  } catch {
    return undefined;
  }
  const store = (spec.client?.options as Record<string, unknown> | undefined)?.authStore;
  return store === "os-keychain" ? "auth login stores the key in the OS keychain, which a bench run must not write (run it in an isolated account)" : undefined;
}

/**
 * The CLI refused an option it does not have. Read from the message, not the exit code: a usage
 * error exits 2 on one CLI and 1 on another (gh), and the code is judged by the exit-code rows.
 */
export function rejectsOption(run: Pick<CliRun, "exit" | "stderr" | "stdout">, option?: string): boolean {
  if (run.exit === 0) return false;
  const refusal = /unknown (flag|option|shorthand flag|argument)|unrecognized (option|argument|arguments)|flag provided but not defined|no such option|unexpected argument|invalid option/i;
  // Only the refusal lines: a usage block printed after them lists every flag the CLI does have.
  const lines = `${run.stderr}\n${run.stdout}`.split("\n").filter((line) => refusal.test(line));
  if (!lines.length) return false;
  if (!option) return true;
  const bare = new RegExp(`[-'"\\s]${option.replace(/^-+/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  return lines.some((line) => line.includes(option) || bare.test(line));
}

/** The status a shell reports for a run: the exit code, or 128 + n for a death by signal n. */
export function shellStatus(run: Pick<CliRun, "exit" | "signal">): number | null {
  if (run.exit !== null) return run.exit;
  if (!run.signal) return null;
  const number = (osConstants.signals as Record<string, number>)[run.signal];
  return number === undefined ? null : 128 + number;
}

/**
 * What a command needs on argv to print JSON. `--json` is the rubric's one spelling; a CLI whose
 * `--json` takes the field list (gh: `--json name,value`) says so when given a bare `--json` and
 * names the fields, and then `--json <every field>` is that command's JSON form. The refusal run is
 * its own window, so it never counts in a criterion's requests.
 */
export async function jsonArgs(ctx: RunContext, argv: readonly string[], script?: Script): Promise<{ args: string[]; fields?: string[] }> {
  const probe = await runCli(ctx, [...argv, "--json"], { ...(script ? { script } : {}) });
  if (probe.exit === 0) return { args: ["--json"] };
  const lines = probe.stderr.split("\n");
  const at = lines.findIndex((line) => /--json/.test(line) && /field/i.test(line));
  if (at < 0) return { args: ["--json"] };
  const fields: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const match = /^\s{1,8}([A-Za-z_][\w.]*)\s*$/.exec(line);
    if (match) fields.push(match[1]!);
    else if (fields.length) break;
  }
  return fields.length ? { args: ["--json", fields.join(",")], fields } : { args: ["--json"] };
}

/**
 * The names a product goes by: the API name's first word ("github"), and the initials of its
 * camel-case parts when there are at least two ("GitHub" gives "gh", "PagerDuty" gives "pd").
 */
export function productNames(subject: Subject): string[] {
  const word = subject.manifest?.api.name?.split(/[^A-Za-z0-9]+/).find(Boolean);
  if (!word) return [];
  const parts = word.match(/[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])/g) ?? [word];
  const out = [word.toLowerCase()];
  if (parts.length >= 2) out.push(parts.map((part) => part[0]!.toLowerCase()).join(""));
  return out;
}

export interface QueryParamFacts {
  name: string;
  /** JSON Schema type ("integer", "string", ...), when the spec names one. */
  kind?: string;
  enum?: string[];
}
export interface OpFacts {
  /** "spec": bench's own reading of the spec file; "model": the kit's ir.json (no spec file). */
  source: "spec" | "model";
  summary?: string;
  query: QueryParamFacts[];
  /** Body properties the schema marks nullable. */
  nullableBody: string[];
}

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json | undefined => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined);

/**
 * What the API description says about a role's operation: query parameter types and enums, the
 * summary and the nullable body fields. The spec is read by bench (role.spec and the spec's own
 * document); a kit's ir.json is the fallback when bench has no spec file. Undefined when neither
 * exists (an exemplar with no pinned spec): a criterion then reports the part as not measured.
 */
export function opFacts(ctx: Pick<RunContext, "subject" | "spec">, role: RoleBinding): OpFacts | undefined {
  const model = ctx.spec();
  if (role.spec) {
    const root = model?.root;
    const op = asObject(asObject(asObject(asObject(root)?.paths)?.[role.spec.path])?.[role.spec.method.toLowerCase()]);
    const query = role.spec.params
      .filter((param) => param.in === "query")
      .map((param) => {
        const schema = asObject(deref(root, param.schema));
        const kind = param.type ?? (typeof schema?.type === "string" ? schema.type : undefined);
        const values = Array.isArray(schema?.enum) ? schema.enum.map(String) : undefined;
        return { name: param.name, ...(kind ? { kind } : {}), ...(values?.length ? { enum: values } : {}) };
      });
    const body = asObject(deref(root, role.spec.body?.schema));
    const props = asObject(body?.properties) ?? {};
    const nullableBody = Object.entries(props)
      .filter(([, schema]) => {
        const resolved = asObject(deref(root, schema));
        return resolved?.nullable === true || (Array.isArray(resolved?.type) && resolved.type.includes("null"));
      })
      .map(([name]) => name);
    return { source: "spec", ...(typeof op?.summary === "string" ? { summary: op.summary } : {}), query, nullableBody };
  }
  const ir = readIr(ctx.subject.root);
  if (!ir) return undefined;
  const [base, id] = role.opKey.split("#");
  const parsed = parseOperationKey(base!);
  const op = ir.resources.flatMap((resource) => resource.operations).find((candidate) => candidate.method.toUpperCase() === parsed?.method && candidate.path === parsed?.path && (!id || candidate.id === id)) as (IrOperation & { summary?: string }) | undefined;
  if (!op) return undefined;
  const props = op.body?.kind === "object" ? op.body.properties : {};
  return {
    source: "model",
    ...(op.summary ? { summary: op.summary } : {}),
    query: op.queryParams.map((param) => ({ name: param.name, kind: param.schema.kind, ...(param.schema.kind === "string" && param.schema.enum?.length ? { enum: param.schema.enum } : {}) })),
    nullableBody: Object.entries(props).filter(([, schema]) => (schema as { nullable?: boolean }).nullable).map(([name]) => name),
  };
}

/** The manifest operations that have a CLI command and an operation in the pinned spec, in manifest order. */
export function boundSpecOps(ctx: Pick<RunContext, "subject" | "spec">): Array<{ key: string; binding: CliBinding; op: SpecOperation }> {
  const model = ctx.spec();
  if (!model) return [];
  return (ctx.subject.manifest?.operations ?? []).flatMap((row) => {
    const op = row.cli ? specOperation(model, row.key) : undefined;
    return row.cli && op ? [{ key: row.key, binding: row.cli, op }] : [];
  });
}

/** The properties and required names of an operation's JSON object body, refs resolved. */
export function bodyShape(root: unknown, op: Pick<SpecOperation, "body">): { properties: Record<string, unknown>; required: string[] } | undefined {
  const schema = asObject(deref(root, op.body?.schema));
  const properties = asObject(schema?.properties);
  if (!properties) return undefined;
  return { properties, required: Array.isArray(schema?.required) ? schema.required.filter((name): name is string => typeof name === "string") : [] };
}

/** A schema that is "text or a number": a oneOf or anyOf whose alternatives are all scalars and include an unconstrained string. */
export function isScalarUnion(root: unknown, schema: unknown): boolean {
  const node = asObject(deref(root, schema));
  const alternatives = (Array.isArray(node?.oneOf) ? node.oneOf : Array.isArray(node?.anyOf) ? node.anyOf : []).map((entry) => asObject(deref(root, entry)));
  const kinds = alternatives.map((entry) => (typeof entry?.type === "string" ? entry.type : undefined));
  // The text alternative must take any word: an enum, a pattern or a format may rightly refuse one.
  const freeText = alternatives.some((entry) => entry?.type === "string" && entry.enum === undefined && entry.const === undefined && entry.pattern === undefined && entry.format === undefined);
  return kinds.length >= 2 && kinds.every((kind) => kind === "string" || kind === "integer" || kind === "number" || kind === "boolean") && freeText;
}

export interface CliRunOptions {
  /** Run another build of the same CLI (a regenerated kit): the entry file, run like the subject's. */
  entry?: string;
  script?: Script;
  /** Extra env on top of the allowlist; undefined removes a name. */
  env?: Record<string, string | undefined>;
  stdin?: string;
  timeoutMs?: number;
  /** The credential env value; null leaves it unset. Default CANARY. */
  credential?: string | null;
  /** The base URL env value; null leaves it unset. Default the recording server. */
  baseUrl?: string | null;
  /** HOME (and XDG_CONFIG_HOME under it). Default: a fresh dir per run. */
  home?: string;
  /** Run under a pseudo-terminal (script(1)); stdin is typed into it. */
  tty?: boolean;
  /** Send this signal to the CLI after this many ms. */
  signal?: { name: NodeJS.Signals; afterMs: number };
  /** Close the CLI's stdout after its first full line (the reader went away, like `| head -1`). */
  closeAfterFirstLine?: boolean;
}

export interface CliRun {
  exit: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
  wire: Exchange[];
  /** The command line, for evidence (no secrets: the canary only). */
  line: string;
  /** ms from spawn to the first stdout byte, when there was one. */
  firstStdoutMs?: number;
  /**
   * The hosts of the requests that reached the recording server in absolute form, which is how a
   * request arrives when the CLI was sent there by a proxy variable ("api.github.localhost"). Empty for
   * a CLI that takes the server's URL as its base URL.
   */
  proxiedHosts: string[];
}

/** The hosts named by absolute-form request lines (see CliRun.proxiedHosts). */
export function absoluteHosts(wire: readonly Exchange[]): string[] {
  return [...new Set(wire.flatMap((exchange) => {
    const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(exchange.request.path);
    return match ? [match[1]!.toLowerCase()] : [];
  }))];
}

export interface EgressLog {
  /** The proxy URL to put in HTTPS_PROXY, ALL_PROXY (and HTTP_PROXY, when the CLI is not reached through it). */
  url: string;
  /** Every host:port a client asked this proxy for since start or clear, in order, repeats kept. */
  hosts(): string[];
  clear(): void;
  close(): Promise<void>;
  /**
   * Whether an https request shows here. A client reaches an https host through a proxy with CONNECT
   * host:port; the log sent itself one at start and looked for it. False means the recording server
   * dropped it unrecorded, and then a criterion must not read an empty log as "no outside host".
   */
  seesConnect: boolean;
}

/**
 * A proxy that connects nothing and writes down what it was asked for: the host and port of every
 * CONNECT (an https request) and of every absolute-form request (plain http). It is a second wirekit
 * recording server with an empty script (every request is answered 502), not a server of its own.
 * Exemplar CLIs already run with every non-local request sent to a dead proxy; pointing the proxy
 * variables here instead shows which hosts a native CLI tries to reach, which the Node connect hook
 * cannot see. Only a CLI that honors the proxy variables is seen.
 */
export async function startEgressLog(): Promise<EgressLog> {
  const server = await startRecordingServer();
  server.load({ steps: [], fallback: { status: 502 } });
  let from = 0;
  const hosts = (): string[] =>
    server
      .exchanges()
      .slice(from)
      .flatMap((exchange) => {
        if (exchange.request.method === "CONNECT") return [exchange.request.path.toLowerCase()];
        const absolute = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(exchange.request.path);
        if (!absolute) return [];
        const authority = absolute[2]!.toLowerCase();
        return [/:\d+$/.test(authority) ? authority : `${authority}:${absolute[1]!.toLowerCase() === "https" ? 443 : 80}`];
      });
  // The log's own check: one CONNECT, sent by hand, must come back as a recorded request.
  const probe = "bench-egress-probe.invalid:443";
  await new Promise<void>((resolvePromise) => {
    const socket = connect(server.port, "127.0.0.1", () => socket.write(`CONNECT ${probe} HTTP/1.1\r\nHost: ${probe}\r\n\r\n`));
    const timer = setTimeout(() => socket.destroy(), 2_000);
    socket.on("data", () => undefined);
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
  const seesConnect = hosts().includes(probe);
  from = server.exchanges().length;
  return {
    url: server.url,
    hosts,
    clear: () => {
      from = server.exchanges().length;
    },
    close: () => server.close(),
    seesConnect,
  };
}

/** The proxy variables that send a CLI's https requests (and others it does not send to the base URL) to an egress log. */
export function egressEnv(target: CliTarget, log: EgressLog): Record<string, string> {
  const env: Record<string, string> = { HTTPS_PROXY: log.url, https_proxy: log.url, ALL_PROXY: log.url, all_proxy: log.url };
  if (!target.baseUrlEnv || !/^http_proxy$/i.test(target.baseUrlEnv)) {
    env.HTTP_PROXY = log.url;
    env.http_proxy = log.url;
  }
  return env;
}

/**
 * bash-completion's entry points, defined only where the shell has none. A completion script made by
 * cobra (and others) calls _get_comp_words_by_ref, __ltrim_colon_completions and _filedir from the
 * bash-completion package, which the script's own docs name as a prerequisite; macOS ships bash
 * without it. These are the package's documented meanings in a few lines (current word, previous
 * word, all words, the word index), so the script under test runs as it would on a machine that has
 * the package. With the package present nothing here is defined.
 */
export const BASH_COMPLETION_ENTRY = `if ! declare -F _get_comp_words_by_ref >/dev/null 2>&1; then
_get_comp_words_by_ref() {
  while [ $# -gt 0 ]; do case "$1" in -n) shift 2 ;; -*) shift ;; *) break ;; esac; done
  local __bench_name
  for __bench_name in "$@"; do
    case "$__bench_name" in
      cur) cur="\${COMP_WORDS[COMP_CWORD]}" ;;
      prev) prev="\${COMP_WORDS[COMP_CWORD-1]}" ;;
      words) words=("\${COMP_WORDS[@]}") ;;
      cword) cword=$COMP_CWORD ;;
    esac
  done
}
fi
declare -F __ltrim_colon_completions >/dev/null 2>&1 || __ltrim_colon_completions() { :; }
declare -F _filedir >/dev/null 2>&1 || _filedir() { :; }
`;

let homes = 0;

/** A fresh HOME for a run (or a shared one a criterion passes to several runs). */
export function freshHome(ctx: RunContext): string {
  const home = join(ctx.scratch, `home-${(homes += 1)}`);
  mkdirSync(join(home, ".config"), { recursive: true });
  return home;
}

/**
 * A pseudo-terminal runner: python3's pty module spawns the CLI on a terminal (stdin, stdout and
 * stderr are all the tty), types the given input after a short delay, copies what the terminal
 * shows to stdout, and writes {"exit": n} as its last stderr line. script(1) is not used because the
 * BSD one refuses a non-terminal stdin.
 */
const PTY_SOURCE = `import json, os, pty, select, sys, time
cmd = json.loads(sys.argv[1])
data = sys.argv[2].encode()
delay = float(sys.argv[3])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
out = sys.stdout.buffer
start = time.time()
sent = not data
while True:
    if not sent and time.time() - start >= delay:
        os.write(fd, data)
        sent = True
    ready, _, _ = select.select([fd], [], [], 0.05)
    if fd in ready:
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out.write(chunk)
        out.flush()
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
sys.stderr.write(json.dumps({"exit": code}) + "\\n")
`;

let ptyOk: boolean | undefined;
/** python3 with a working pty module is on PATH. */
export function ttyRunner(): boolean {
  if (ptyOk === undefined) ptyOk = spawnSync("python3", ["-I", "-c", "import pty"], { encoding: "utf8" }).status === 0;
  return ptyOk;
}

/** The environment a CLI run gets: a scratch HOME, the subject's fixed variables, the base URL and the credential. */
export function cliEnv(target: CliTarget, serverUrl: string, home: string, options: Pick<CliRunOptions, "env" | "credential" | "baseUrl"> = {}): Record<string, string | undefined> {
  return {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData"),
    ...(target.noEgress ? NO_EGRESS_ENV : {}),
    ...target.env,
    ...(target.baseUrlEnv ? { [target.baseUrlEnv]: options.baseUrl === null ? undefined : (options.baseUrl ?? serverUrl) } : {}),
    ...(target.credentialEnv ? { [target.credentialEnv]: options.credential === null ? undefined : (options.credential ?? CANARY) } : {}),
    ...(options.env ?? {}),
  };
}

let windows = 0;

/** Run the CLI once against the recording server; every request it sends is in `wire`. */
export async function runCli(ctx: RunContext, argv: readonly string[], options: CliRunOptions = {}): Promise<CliRun> {
  const target = cliTarget(ctx);
  if (!target) throw new Error("the subject has no CLI load spec");
  const server = await ctx.server();
  server.load(options.script ?? { steps: [] });
  const home = options.home ?? freshHome(ctx);
  mkdirSync(join(home, ".config"), { recursive: true });
  const env = cliEnv(target, server.url, home, options);
  const js = options.entry ? /\.(c|m)?js$/.test(options.entry) : false;
  let command = options.entry ? (js ? process.execPath : options.entry) : target.command;
  let args = [...(options.entry ? (js ? [options.entry] : []) : target.prefix), ...argv];
  if (options.tty) {
    if (!ttyRunner()) throw new Error("no python3 with a pty module for a pseudo-terminal run");
    args = ["-I", "-c", PTY_SOURCE, JSON.stringify([command, ...args]), options.stdin ?? "", "0.5"];
    command = "python3";
  }
  const id = `cli-${(windows += 1)}`;
  server.openWindow(id);
  const started = performance.now();
  let firstStdoutMs: number | undefined;
  const result = await new Promise<Omit<CliRun, "wire" | "line" | "proxiedHosts">>((resolvePromise) => {
    const child = spawn(command, args, { cwd: home, env: allowlistedEnv(env), detached: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      firstStdoutMs ??= performance.now() - started;
      if (stdout.length < 16 * 1024 * 1024) stdout += chunk;
      if (options.closeAfterFirstLine && stdout.includes("\n")) child.stdout.destroy();
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 16 * 1024 * 1024) stderr += chunk;
    });
    const killGroup = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, options.timeoutMs ?? 30_000);
    const signalTimer = options.signal
      ? setTimeout(() => {
          try {
            if (child.pid) process.kill(child.pid, options.signal!.name);
          } catch {
            /* gone */
          }
        }, options.signal.afterMs)
      : undefined;
    child.on("error", (error) => {
      clearTimeout(timer);
      if (signalTimer) clearTimeout(signalTimer);
      resolvePromise({ exit: null, signal: null, stdout, stderr: `${stderr}${error.message}\n`, ms: performance.now() - started, timedOut });
    });
    child.on("close", (exit, signal) => {
      clearTimeout(timer);
      if (signalTimer) clearTimeout(signalTimer);
      killGroup();
      resolvePromise({ exit, signal, stdout, stderr, ms: performance.now() - started, timedOut });
    });
    if (options.stdin !== undefined && !options.tty) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
  if (options.tty) {
    // The pty runner reports the CLI's own exit code on its last stderr line.
    const lines = result.stderr.trimEnd().split("\n");
    const last = lines.pop() ?? "";
    try {
      const parsed = JSON.parse(last) as { exit?: number };
      if (typeof parsed.exit === "number") {
        result.exit = parsed.exit;
        result.stderr = lines.join("\n");
      }
    } catch {
      /* the runner itself failed; keep its exit */
    }
  }
  const raw = await server.closeWindow({ maxWaitMs: 2_000 });
  return { ...result, wire: originForm(raw), proxiedHosts: absoluteHosts(raw), line: [target.bin, ...argv].join(" "), ...(firstStdoutMs !== undefined ? { firstStdoutMs } : {}) };
}

export interface ManyRuns {
  runs: number;
  /** Runs that did not exit 0. */
  failed: number;
  wire: Exchange[];
  proxiedHosts: string[];
}

/**
 * The same command line `count` times, a few at a time, each in its own scratch HOME, as one window
 * of the recording server. For what only shows on some runs (a CLI that samples its telemetry).
 */
export async function runCliMany(ctx: RunContext, argv: readonly string[], count: number, options: Pick<CliRunOptions, "script" | "env" | "credential" | "baseUrl"> & { stopWhen?: () => boolean } = {}): Promise<ManyRuns> {
  const target = cliTarget(ctx);
  if (!target) throw new Error("the subject has no CLI load spec");
  const server = await ctx.server();
  server.load(options.script ?? { steps: [] });
  const id = `cli-${(windows += 1)}`;
  server.openWindow(id);
  let started = 0;
  let failed = 0;
  const one = async (): Promise<void> => {
    while (started < count && !options.stopWhen?.()) {
      started += 1;
      const home = freshHome(ctx);
      const exit = await new Promise<number | null>((resolvePromise) => {
        const child = spawn(target.command, [...target.prefix, ...argv], { cwd: home, env: allowlistedEnv(cliEnv(target, server.url, home, options)), detached: true, stdio: ["ignore", "ignore", "ignore"] });
        const timer = setTimeout(() => {
          try {
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            /* gone */
          }
        }, 30_000);
        child.on("error", () => {
          clearTimeout(timer);
          resolvePromise(null);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          resolvePromise(code);
        });
      });
      if (exit !== 0) failed += 1;
    }
  };
  await Promise.all(Array.from({ length: 6 }, one));
  const raw = await server.closeWindow({ maxWaitMs: 2_000 });
  return { runs: started, failed, wire: originForm(raw), proxiedHosts: absoluteHosts(raw) };
}

/**
 * Run with optional flags (a bound on retries, a timeout) that only shape the run: when the CLI
 * refuses the first of them as unknown, run again without them. The row then measures what it is
 * about, not a missing knob another row judges.
 */
export async function runWithOptional(ctx: RunContext, argv: readonly string[], optional: readonly string[], options: CliRunOptions = {}): Promise<CliRun & { dropped: boolean }> {
  if (!optional.length) return { ...(await runCli(ctx, argv, options)), dropped: false };
  const first = await runCli(ctx, [...argv, ...optional], options);
  if (!rejectsOption(first, optional[0])) return { ...first, dropped: false };
  return { ...(await runCli(ctx, argv, options)), dropped: true };
}

/** The ids of the rows a list script's first page holds (numbers stay numbers). */
export function pageIds(steps: readonly Step[] | undefined, role: RoleBinding): string[] {
  const first = steps?.find((step) => step.id === "page-0")?.respond[0]?.body;
  const body = first && "json" in first ? first.json : undefined;
  const itemsPath = role.pagination?.itemsPath ?? "$.data";
  let items: unknown = body;
  for (const key of itemsPath.replace(/^\$\.?/, "").split(".").filter(Boolean)) items = items && typeof items === "object" ? (items as Record<string, unknown>)[key] : undefined;
  return Array.isArray(items) ? items.map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>).id : undefined)).filter((id) => id !== undefined).map(String) : [];
}

/** The manifest's CLI binding for an operation key. */
export function cliBindingFor(subject: Subject, opKey: string): CliBinding | undefined {
  return subject.manifest?.operations.find((row) => row.key === opKey)?.cli;
}

/** kebab-case of a wire name: customer_id gives customer-id, perPage gives per-page. */
export function kebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

/**
 * Body fields a CLI takes one by one: as positionals (gh label create <name>) or as per-field flags
 * (--color). An exemplar's bindings.json declares them on its cli binding; the wirekit binding type has
 * only bodyFlag (a core change request asks for these two fields).
 */
export function bodyFields(binding: CliBinding): { positionals: string[]; flags: Record<string, string> } {
  const extra = binding as CliBinding & { bodyPositionals?: unknown; bodyFlags?: unknown };
  const positionals = Array.isArray(extra.bodyPositionals) ? extra.bodyPositionals.filter((name): name is string => typeof name === "string") : [];
  const flags = extra.bodyFlags && typeof extra.bodyFlags === "object" ? Object.fromEntries(Object.entries(extra.bodyFlags as Record<string, unknown>).filter((pair): pair is [string, string] => typeof pair[1] === "string")) : {};
  return { positionals, flags };
}

/** The value of a body field on argv. */
function argText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * argv for a call: the binding's words, path values as positionals, body positionals, query flags, then
 * the body: per-field flags where the binding declares them, the rest as JSON through bodyFlag.
 */
export function argvFor(binding: CliBinding, args: Partial<CallArgs>, options: { bodyAs?: "flag" | "none" } = {}): string[] {
  const out = [...binding.argv];
  for (const name of binding.positionals) out.push(String(args.path?.[name] ?? `${name}_1`));
  const fields = bodyFields(binding);
  const body = args.body !== undefined && options.bodyAs !== "none" ? args.body : undefined;
  const object = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  for (const name of fields.positionals) if (object && object[name] !== undefined) out.push(argText(object[name]));
  for (const [wire, value] of Object.entries(args.query ?? {})) {
    const flag = binding.flags[wire];
    if (flag && value !== undefined) out.push(flag, String(value));
  }
  if (body === undefined) return out;
  if (object && (fields.positionals.length || Object.keys(fields.flags).length)) {
    const rest: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(object)) {
      if (fields.positionals.includes(name)) continue;
      const flag = fields.flags[name];
      if (flag) out.push(flag, argText(value));
      else rest[name] = value;
    }
    if (Object.keys(rest).length && binding.bodyFlag) out.push(binding.bodyFlag, JSON.stringify(rest));
    return out;
  }
  if (binding.bodyFlag) out.push(binding.bodyFlag, JSON.stringify(body));
  return out;
}

/** The operation's path with the call's path values filled in ("/repos/o/r/actions/caches"). */
export function filledPath(opKey: string, args: Partial<CallArgs>): string {
  const template = opKey.split("#")[0]!.replace(/^[A-Z]+\s+/, "");
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(String(args.path?.[name] ?? `${name}_1`)));
}

/**
 * buildPages names every row "item-<page>-<index>"; an API whose ids are numbers (GitHub) would then
 * fail to decode its own list. Rows keep the sample item's id type: a number becomes
 * (page + 1) * 1000 + index.
 */
function numericIds(role: RoleBinding, steps: Step[] | undefined): Step[] | undefined {
  const sample = role.item?.() as Record<string, unknown> | undefined;
  if (!steps || typeof sample?.id !== "number") return steps;
  return JSON.parse(JSON.stringify(steps).replace(/"item-(\d+)-(\d+)"/g, (_, page: string, index: string) => String((Number(page) + 1) * 1000 + Number(index)))) as Step[];
}

/**
 * `pages` full pages of a list in the API's own shape. A role whose pagination says linkHeader
 * (GitHub: RFC 8288 Link rel="next") gets every page but the last with a Link header that names
 * the next page on the recording server; other roles use the role's own pagesScript.
 */
export function pageSteps(role: RoleBinding, pages: number, perPage: number, serverUrl: string): Step[] | undefined {
  const pagination = role.pagination as (RoleBinding["pagination"] & { linkHeader?: boolean }) | undefined;
  if (!pagination?.linkHeader) return numericIds(role, role.pagesScript?.(pages, perPage));
  const base = role.pagesScript?.(1, perPage)?.find((step) => step.id === "page-0");
  const template = base?.respond[0];
  const itemsPath = pagination.itemsPath ?? "$.data";
  if (!template || template.body === undefined || !("json" in template.body)) return undefined;
  const path = filledPath(role.opKey, role.args);
  const steps: Step[] = [];
  for (let index = pages - 1; index >= 0; index -= 1) {
    const items = Array.from({ length: perPage }, (_, position) => {
      const item = structuredClone(role.item?.()) as unknown;
      if (item && typeof item === "object" && "id" in (item as Record<string, unknown>)) (item as Record<string, unknown>).id = typeof (item as Record<string, unknown>).id === "number" ? (index + 1) * 1000 + position : `item-${index}-${position}`;
      return item;
    });
    const body = itemsPath === "$" ? items : setPath(structuredClone((template.body as { json: unknown }).json), itemsPath, items);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (index < pages - 1) headers.link = `<${serverUrl}${path}?${pagination.param}=${index + 2}${pagination.limitParam ? `&${pagination.limitParam}=${perPage}` : ""}>; rel="next"`;
    const match = index === 0 ? role.match : { ...role.match, query: { ...(role.match.query ?? {}), [pagination.param]: `^${index + 1}$` } };
    steps.push({ id: `page-${index}`, match, respond: [{ status: 200, headers, body: { json: body } }] });
  }
  return steps;
}

/** Every JSON document a stream of text holds, one per line, or the whole text as one. */
export function jsonDocuments(text: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    return [JSON.parse(trimmed)];
  } catch {
    const out: unknown[] = [];
    for (const line of trimmed.split("\n")) {
      try {
        out.push(JSON.parse(line));
      } catch {
        return out.length ? out : [];
      }
    }
    return out;
  }
}

/** The rows of a list output: a bare array, or the array under data, items or results. */
export function rowsOf(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    for (const key of ["data", "items", "results"]) {
      const inner = (value as Record<string, unknown>)[key];
      if (Array.isArray(inner)) return inner;
    }
  }
  return undefined;
}

/** The single-line JSON error a CLI wrote to stderr under --json, when it wrote one. */
export function jsonError(stderr: string): Record<string, unknown> | undefined {
  for (const line of stderr.trim().split("\n").reverse()) {
    try {
      const value = JSON.parse(line) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
  }
  return undefined;
}

/** ANSI escape sequences present. */
export function hasAnsi(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /\u001b\[/.test(text);
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
}

/** The product word the CLI should be named after: the API name's first word. */
export function productWord(subject: Subject): string | undefined {
  return subject.manifest?.api.name?.split(/[^A-Za-z0-9]+/).find(Boolean)?.toLowerCase();
}

export const GENERATOR_NAMES = ["lockstep", "stainless", "speakeasy", "fern", "openapi-generator", "openapigenerator", "swagger", "autorest", "kiota"];

export interface CommandTree {
  commands: Array<{ name: string; flags?: Array<{ name: string; type?: string; enum?: unknown[] }>; args?: unknown[]; aliases?: string[]; examples?: unknown[] }>;
  [key: string]: unknown;
}

/** `help --all --json`, parsed, or undefined when the CLI has no machine-readable help. */
export async function commandTree(ctx: RunContext): Promise<CommandTree | undefined> {
  for (const argv of [["help", "--all", "--json"], ["help", "--json"], ["--help", "--json"]]) {
    const run = await runCli(ctx, argv);
    if (run.exit !== 0) continue;
    const doc = jsonDocuments(run.stdout)[0];
    if (doc && typeof doc === "object" && Array.isArray((doc as CommandTree).commands)) return doc as CommandTree;
  }
  return undefined;
}

/**
 * The folders a reader looks in for the CLI's own files (README, AGENTS.md, skills): every folder from
 * the CLI entry up to the subject root, nearest first. A kit is its root (the entry sits in bin/); an
 * npm package unpacks under package/; a release archive keeps its files beside bin/ in its top folder
 * (gh_2.105.0_macOS_arm64/). No folder is named; the entry decides.
 */
export function cliRoots(ctx: RunContext): string[] {
  const root = resolve(ctx.subject.root);
  const target = cliTarget(ctx);
  const entry = target ? (target.prefix[0] ?? target.command) : undefined;
  const out: string[] = [];
  if (entry && resolve(entry).startsWith(root + sep)) {
    for (let dir = dirname(resolve(entry)); dir.startsWith(root + sep); dir = dirname(dir)) out.push(dir);
  }
  out.push(root);
  return [...new Set(out)];
}

/** The README of the nearest CLI root that has one (README.md, README, readme.markdown, README.txt). */
export function cliReadme(ctx: RunContext): { file: string; text: string } | undefined {
  for (const dir of cliRoots(ctx)) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    const name = names.find((candidate) => /^readme(\.(md|markdown|txt))?$/i.test(candidate));
    if (name) return { file: relative(ctx.subject.root, join(dir, name)) || name, text: readFileSync(join(dir, name), "utf8") };
  }
  return undefined;
}

const SKIP_TREE = (rel: string) => /^(dist|build|vendor|\.venv|target)(\/|$)/.test(rel);
export const CI_FILE = /(^|\/)(\.github\/workflows\/[^/]+\.ya?ml|ci\/[^/]+\.ya?ml|\.gitlab-ci\.ya?ml|\.circleci\/config\.ya?ml|azure-pipelines\.ya?ml|\.goreleaser\.ya?ml)$/;
/**
 * Test files: under a test dir at any depth (gh keeps its testscript files in acceptance/testdata/<group>/),
 * or *.test.* / *.spec.* / *_test.go / test_*.py, in a language a test is written in.
 */
export const TEST_FILE = /((^|\/)(tests?|__tests__|spec|acceptance)\/(?:[^/]+\/)*[^/]+\.(m?[jt]s|cjs|py|sh|go|rs|rb|txtar)$|\.(test|spec)\.[cm]?[jt]s$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$)/;

/** The subject's files (dist, build, vendor, node_modules and .git left out), relative to its root. */
export function treeFiles(ctx: RunContext): string[] {
  return listFiles(ctx.subject.root, SKIP_TREE);
}

/**
 * A row about the CLI's repository (its tests, its committed snapshot, its README or agent files) cannot
 * be read on a published artifact that carries no CI file and no test: the exemplar lock pins the
 * release archive or package, not the source tree (the same rule as the mcp and py-sdk areas). A kit
 * is the whole tree its generator writes, so a missing piece there is a finding, not a gap.
 */
export function repoScopeGap(ctx: RunContext, what: string): string | undefined {
  if (ctx.subject.kind !== "exemplar") return undefined;
  if (treeFiles(ctx).some((file) => CI_FILE.test(file) || TEST_FILE.test(file))) return undefined;
  return `the subject is the published CLI artifact, which carries no CI file and no test; ${what} live in the CLI's source repository, which the exemplar lock does not pin (repo scope)`;
}

/** A 2xx answer for every role the subject has (one page for a list), for runs that may call any of them. */
export function roleSteps(ctx: RunContext, names: readonly RoleName[] = ["list", "get", "create", "update", "delete"]): Step[] {
  return names.flatMap((name) => {
    const role = ctx.role(name);
    return role ? [{ id: `role-${name}`, match: role.match, respond: [role.ok()] }] : [];
  });
}

/** A usage error (bad flag, command or argument count), read from the message whatever the exit code. */
export function usageRefusal(run: Pick<CliRun, "exit" | "stderr" | "stdout">): boolean {
  if (run.exit === 0) return false;
  return rejectsOption(run) || /unknown command|unknown subcommand|no such command|accepts \d+ arg|requires (at least|at most|exactly) \d+ arg|invalid argument|required flag|missing required|usage error|did you mean/i.test(`${run.stderr}\n${run.stdout}`);
}

export interface LineCheck {
  /** The line parses: under --dry-run it exits 0 and sends nothing; run live it is not a usage error. */
  parses: boolean;
  run: CliRun;
  /** How it was checked: "dry-run", or "live" for a CLI with no --dry-run. */
  how: "dry-run" | "live";
}

/**
 * Does a documented command line parse against the CLI? With a --dry-run (the rubric's test) the line runs
 * planned: exit 0 and no request. A CLI with no --dry-run (gh) runs the line against the recording
 * server, every request answered with a 2xx, and it parses unless the CLI calls it a usage error (by
 * message, or exit 2, the rubric's usage code). `state.dryRun` remembers what the first line found.
 */
export async function checkLine(ctx: RunContext, words: readonly string[], state: { dryRun?: boolean }, options: CliRunOptions = {}): Promise<LineCheck> {
  const answer: CliRunOptions = { ...options, script: options.script ?? { steps: roleSteps(ctx), fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } } };
  const informational = words.includes("--help") || words.includes("-h") || words[0] === "help" || words.includes("--version");
  if (state.dryRun !== false && !informational) {
    const planned = words.includes("--dry-run") ? [...words] : [...words, "--dry-run"];
    const run = await runCli(ctx, planned, answer);
    if (words.includes("--dry-run") || !rejectsOption(run, "--dry-run")) {
      state.dryRun = true;
      return { parses: run.exit === 0 && run.wire.length === 0, run, how: "dry-run" };
    }
    state.dryRun = false;
  }
  const run = await runCli(ctx, words, answer);
  return { parses: !usageRefusal(run) && run.exit !== 2, run, how: "live" };
}

/**
 * The CLI command lines an agent or a reader copies from a doc: inline code spans and shell fence lines
 * that start with the binary (a "$ " prompt dropped), templates with <placeholders> left out.
 */
export function commandLines(text: string, bin: string): string[] {
  const lines = new Set<string>();
  const quoted = bin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const match of text.matchAll(new RegExp(`\`(${quoted} [^\`\n]+)\``, "g"))) if (!/[<{[]/.test(match[1]!) && !isTemplate(match[1]!)) lines.add(match[1]!.trim());
  for (const fence of text.matchAll(/```(?:sh|bash|shell|console|zsh)\n([\s\S]*?)```/g)) {
    for (const raw of fence[1]!.split("\n")) {
      const line = raw.trim().replace(/^\$\s+/, "");
      if (line.startsWith(`${bin} `) && !/<[a-z]/i.test(line) && !isTemplate(line)) lines.add(line);
    }
  }
  return [...lines];
}

/**
 * A line that stands for several command lines, not one to copy: a word that is an ellipsis
 * (`gh search ...`) or a list of alternatives with no spaces (`gh search issues|prs|code`). A real
 * pipe has spaces around it.
 */
function isTemplate(line: string): boolean {
  return line.split(/\s+/).some((word) => word === "..." || word === "\u2026" || /^[\w-]+(\|[\w-]+)+$/.test(word));
}

const SNAPSHOT_EXT = /\.(json|ya?ml|snap|golden|toml)$/i;
const SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A data file records a CLI command when it holds the command's words as the command (not inside
 * another word): joined ("orders list"), as the argv array of a command key ("argv": ["orders",
 * "list"]; a bare array does not count, since an SDK binding's method path is the same words), or as a
 * resource and command pair ({"resource": "orders", "command": "list"}). Prose (markdown, text) never
 * counts.
 */
export function recordsCommand(text: string, argv: readonly string[]): boolean {
  if (!argv.length) return false;
  const joined = new RegExp(`(^|[^\\w-])${argv.map(escapeRe).join(" ")}($|[^\\w-])`, "m");
  if (joined.test(text)) return true;
  const array = argv.map((word) => `["']${escapeRe(word)}["']`).join("\\s*,\\s*");
  if (new RegExp(`["']?(?:argv|args|command|commands|commandPath|command_path|cmd|words)["']?\\s*:\\s*\\[\\s*${array}\\s*\\]`).test(text)) return true;
  if (argv.length >= 2) {
    const resource = escapeRe(argv[0]!);
    const command = escapeRe(argv[argv.length - 1]!);
    const pair = new RegExp(`"resource"\\s*:\\s*"${resource}"\\s*,\\s*"(?:command|subcommand)"\\s*:\\s*"${command}"|"(?:command|subcommand)"\\s*:\\s*"${command}"\\s*,\\s*"resource"\\s*:\\s*"${resource}"`);
    if (pair.test(text)) return true;
  }
  return false;
}

export interface SnapshotFile {
  file: string;
  text: string;
  /** The manifest's CLI commands this file records. */
  commands: string[];
}

/** Data files in the subject tree that record at least half of the CLI's commands, most commands first. */
export function cliSnapshots(ctx: RunContext, commands: ReadonlyArray<readonly string[]>): SnapshotFile[] {
  if (!commands.length) return [];
  const out: SnapshotFile[] = [];
  for (const file of treeFiles(ctx)) {
    if (!SNAPSHOT_EXT.test(file)) continue;
    const path = join(ctx.subject.root, file);
    try {
      if (statSync(path).size > SNAPSHOT_MAX_BYTES) continue;
    } catch {
      continue;
    }
    const text = readFileSync(path, "utf8");
    const recorded = commands.filter((argv) => recordsCommand(text, argv)).map((argv) => argv.join(" "));
    if (recorded.length * 2 >= commands.length) out.push({ file, text, commands: recorded });
  }
  return out.sort((a, b) => b.commands.length - a.commands.length);
}

/** A Node --require hook that logs every outbound connection's host and port, one JSON line per connection. */
export function netHook(dir: string, name = "bench-nethook"): { path: string; log: string } {
  const path = join(dir, `${name}.cjs`);
  const log = join(dir, `${name}.log`);
  writeFileSync(
    path,
    `// bench: log outbound connections (TEL-1)
const fs = require("node:fs");
const net = require("node:net");
const log = ${JSON.stringify(log)};
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  try {
    // Node calls connect with its normalized [options, callback] array, or with (options) or (port, host).
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = typeof first === "object" && first !== null ? first : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
    if (options.path === undefined) fs.appendFileSync(log, JSON.stringify({ host: options.host ?? "localhost", port: options.port }) + "\\n");
  } catch {}
  return original.apply(this, args);
};
`,
  );
  return { path, log };
}
