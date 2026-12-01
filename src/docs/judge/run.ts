// The run judge (design PR 9 section 4.5, "Run"; stage E2): the execute and compile tiers.
//
// planRuns decides, without running anything, the strongest tier each request block can be judged at:
//   sent      Lockstep sends the lowered request itself through DocsTarget.send (a stand-in; a live target's
//             reads are sent by the live judge, so no request goes twice)
//   ran       the snippet runs as written in a child process; its requests are recorded by the proxy
//   compiled  type-checked (TypeScript, by the SDK judge's compiler check) or built (Go, here); nothing runs
//   static    the static judges only
// A snippet runs only when its requests cannot leave the machine (scope cut X2) and only against an SDK the
// user gave by local path or a Lockstep kit (decision D4, cut X3), and only inside an OS sandbox (sandbox-exec on
// macOS) whose profile is the boundary: the network to the recording proxy's loopback port only and, for Node, the
// file system to its run folder plus read-only access to what Node and the SDK need. Node's preload only redirects
// API hosts to the proxy; it is never the boundary. Python and Go run only when the SDK's base URL can be set from
// outside. Without an OS sandbox no snippet runs.
//
// PR 5's docs subject (src/subjects/docs.ts) runs a kit's README fences. It does not run site blocks, so this
// file runs them; one of the two runs a block, never both.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Evidence, Finding } from "../../findings/types.js";
import type { LanguageId } from "../../lang.js";
import type { SpawnResult } from "../../runtime/spawn.js";
import type { Exchange } from "../../wirekit/exchange.js";
import type { DocBlock, Hole, SdkCall, WireCall } from "../types.js";
import { docsKindOf } from "./pr5-kinds.js";
import { notSentReason, type DocsTarget } from "./target.js";
import type { DocsIssue, Judge, JudgeInput, Observation, RunPlan, RunTier } from "./types.js";

export interface RunOptions {
  /** --run: snippets may run or be built. Without it nothing runs and Go is not built. */
  run?: boolean;
  /**
   * SDK artifacts ("sdk:<label>") that may be run or built against: given by local path with --sdk, or a
   * Lockstep kit. An SDK Lockstep found by itself is never listed (decision D4). Default: none.
   */
  runnable?: readonly string[];
  /** Per SDK artifact, the environment variable that sets its base URL (a kit's env.python.baseUrl, or one PR 4 read). */
  baseUrlEnv?: Readonly<Record<string, string>>;
  /** Where snippets are written. Default ctx.workspace.scratch("docs-run"). */
  scratch?: string;
  /** GOCACHE for go build and go run. Default <scratch>/gocache. */
  goCache?: string;
  /** The compiled Node preload. Default: preload/node.js next to this module (preload/node.ts when run from source). */
  preload?: string;
  /**
   * The OS sandbox on this machine (networkSandbox). No snippet runs without one: Node's preload and the proxy
   * variables of Python and Go are conventions that code in the same process can undo or ignore.
   */
  sandbox?: SnippetSandbox;
}

/** An OS sandbox that runs a child under a per-run profile: sandbox-exec (macOS seatbelt). */
export interface SnippetSandbox {
  seatbelt: string;
}

/** What one sandboxed child may do. A list that is left out is not limited by the profile. */
export interface SandboxPolicy {
  /** Loopback ports the child may connect to (the recording proxy). Empty: no network at all. */
  ports: readonly number[];
  /** Folders the child may write in. Left out: writes are not limited (Python, Go). */
  write?: readonly string[];
  /** Folders the child may read, besides the system's own (SYSTEM_READ). Left out: reads are not limited. */
  read?: readonly string[];
  /** Single files the child may read (the preload, the package.json files Node looks up next to it). */
  readFiles?: readonly string[];
  /** The only executables the child may exec; it may not fork. Left out: not limited. */
  exec?: readonly string[];
}

/** What any macOS process reads to start: the OS, its libraries, the time zone data and the devices. */
const SYSTEM_READ: readonly string[] = ["/System", "/usr/lib", "/usr/share", "/private/var/db/timezone", "/dev"];
const DEVICE_WRITE: readonly string[] = ["/dev/null", "/dev/tty", "/dev/stdout", "/dev/stderr"];

function sbplString(path: string): string {
  return `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The macOS seatbelt profile for one snippet run. The network: only the loopback ports in the policy (the proxy),
 * so neither a public address nor another local service is reachable, and Unix sockets are refused, so a name
 * lookup cannot leave either. Optionally: writes only in the run folder, reads only of the system, the toolchain and
 * the SDK (file metadata stays readable, as module resolution stats every parent folder), no fork, exec of the
 * toolchain only, and no executable mapping of a file the child wrote.
 */
export function sandboxProfile(policy: SandboxPolicy): string {
  const lines = ["(version 1)", "(allow default)", "(deny network*)"];
  for (const port of policy.ports) lines.push(`(allow network* (remote ip "localhost:${port}"))`);
  if (policy.write) {
    lines.push("(deny file-write*)", `(allow file-write* ${[...DEVICE_WRITE.map((path) => `(literal ${sbplString(path)})`), ...policy.write.map((path) => `(subpath ${sbplString(path)})`)].join(" ")})`);
    for (const path of policy.write) lines.push(`(deny file-map-executable (subpath ${sbplString(path)}))`);
  }
  if (policy.read) {
    const subpaths = [...SYSTEM_READ, ...policy.read].map((path) => `(subpath ${sbplString(path)})`);
    const literals = ["/", ...(policy.readFiles ?? [])].map((path) => `(literal ${sbplString(path)})`);
    lines.push("(deny file-read*)", "(allow file-read-metadata)", `(allow file-read* ${[...literals, ...subpaths].join(" ")})`);
  }
  if (policy.exec) lines.push("(deny process-fork)", "(deny process-exec)", `(allow process-exec ${policy.exec.map((path) => `(literal ${sbplString(path)})`).join(" ")})`);
  return lines.join("\n");
}

/** The OS sandbox on this machine, or undefined when there is none (then no snippet runs). */
export function networkSandbox(ctx: JudgeInput["ctx"]): SnippetSandbox | undefined {
  const seatbelt = ctx.spawn.which("sandbox-exec");
  return seatbelt ? { seatbelt } : undefined;
}

/** The argv that runs `command` inside the sandbox under the policy. */
export function sandboxArgv(sandbox: SnippetSandbox, policy: SandboxPolicy, command: string, args: readonly string[]): [string, ...string[]] {
  return [sandbox.seatbelt, "-p", sandboxProfile(policy), command, ...args];
}

/** The loopback port of the target's base URL (the recording proxy), or none when the base URL is not on loopback. */
export function loopbackPorts(baseUrl: string): number[] {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return [];
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host !== "localhost" && host !== "::1" && !/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return [];
  return [Number(url.port || (url.protocol === "https:" ? 443 : 80))];
}

/** Why a snippet that would run does not: there is no OS sandbox. The run judge reports these blocks as not judged. */
export const NO_SANDBOX_NODE = "no OS sandbox (sandbox-exec) on this machine, so a Node snippet is not run";
const NO_SANDBOX_PYTHON_GO = "no OS network sandbox (sandbox-exec) on this machine, so a Python or Go snippet could leave it";

/** Per child process (design 4.5). */
export const RUN_TIMEOUT_MS = 30_000;
/** The one credential a snippet gets, under every credential name it uses: a fixed placeholder, never a real key. */
export const PLACEHOLDER_KEY = "lockstep_placeholder_key_0000000000000000";
/** Proxy variables point here: a loopback port nothing listens on, so a client that honors them cannot leave the machine. */
const CLOSED_PROXY = "http://127.0.0.1:9";
const RAN_LANGUAGES: ReadonlySet<LanguageId> = new Set(["ts", "js", "python", "go"]);
const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

interface SdkRef {
  artifact: `sdk:${string}`;
  language: LanguageId;
  root?: string;
  packageName?: string;
}

function sdkRefs(input: JudgeInput): SdkRef[] {
  return input.sdks.map((sdk) => {
    const name = sdk.read?.model.package?.name;
    return { artifact: sdk.artifact, language: sdk.language, ...(sdk.root ? { root: sdk.root } : {}), ...(name ? { packageName: name } : {}) };
  });
}

/** The SDK an SdkCall imports: by package name, by artifact label, or the only SDK of the language. */
function sdkFor(call: SdkCall, sdks: readonly SdkRef[]): SdkRef | undefined {
  const sameFamily = (language: LanguageId): boolean => language === call.language || (["ts", "js"].includes(language) && ["ts", "js"].includes(call.language));
  const candidates = sdks.filter((sdk) => sameFamily(sdk.language));
  return candidates.find((sdk) => sdk.packageName === call.package || sdk.artifact === `sdk:${call.package}`) ?? (candidates.length === 1 ? candidates[0] : undefined);
}

function wireCalls(block: DocBlock): WireCall[] {
  return block.lowered.filter((lowered): lowered is WireCall => lowered.kind === "wire");
}

function sdkCalls(block: DocBlock): SdkCall[] {
  return block.lowered.filter((lowered): lowered is SdkCall => lowered.kind === "sdk");
}

/** The environment variable that points this SDK at the target: given by the caller, or --set base-url-env:<package>=<NAME>. */
function baseUrlEnvOf(sdk: SdkRef, call: SdkCall | undefined, input: JudgeInput, options: RunOptions): string | undefined {
  const fromSet = (name: string | undefined): string | undefined => (name !== undefined ? input.set[`base-url-env:${name}`] : undefined);
  return options.baseUrlEnv?.[sdk.artifact] ?? fromSet(call?.package) ?? fromSet(sdk.packageName) ?? fromSet(sdk.artifact.slice(4));
}

/** Every request block of the model with its group: grouped blocks first, then API blocks in no group. */
function requestBlocks(input: JudgeInput): Array<{ group: string; block: DocBlock }> {
  const out: Array<{ group: string; block: DocBlock }> = [];
  const seen = new Set<string>();
  for (const group of input.model.groups) {
    for (const block of group.requests) {
      if (seen.has(block.id)) continue;
      seen.add(block.id);
      out.push({ group: group.id, block });
    }
  }
  for (const block of input.model.blocks) {
    if (seen.has(block.id) || block.kind !== "api") continue;
    seen.add(block.id);
    out.push({ group: "", block });
  }
  return out;
}

function planOf(input: JudgeInput, block: DocBlock, options: RunOptions, sdks: readonly SdkRef[]): { tier: RunTier; why: string } {
  const check = block.contract.check;
  if (check === "skip") return { tier: "static", why: "the fence asks not to be checked" };
  if (check === "static") return { tier: "static", why: "the fence asks for static checks only" };
  if (block.kind !== "api") return { tier: "static", why: `a ${block.kind} block is not sent or run` };
  const target = input.target;

  const wires = wireCalls(block);
  if (wires.length > 0 && block.hostClass === "api") {
    if (!target) return { tier: "static", why: "no target: --execute or --base-url sends the lowered request" };
    if (target.readOnly && wires.some((call) => !READ_METHODS.has(call.method.toUpperCase()))) return { tier: "static", why: "a write is never sent to a live API" };
    return { tier: "sent", why: target.kind === "live" ? "the lowered request is sent to the live API (GET and HEAD only)" : "the lowered request is sent to the stand-in" };
  }

  const language = block.language;
  const call = sdkCalls(block)[0];
  if (!language || !RAN_LANGUAGES.has(language) || !call) return { tier: "static", why: language && RAN_LANGUAGES.has(language) ? "no SDK call to run" : "Lockstep runs ts, js, python and go snippets only" };
  const sdk = sdkFor(call, sdks);
  if (!sdk) return { tier: "static", why: `no SDK given for ${call.package}` };
  const runnable = Boolean(sdk.root) && (options.runnable ?? []).includes(sdk.artifact);
  const compiledTs = (language === "ts" || language === "js") && (sdk.language === "ts" || sdk.language === "js");
  const wantsRun = options.run === true || check === "run";

  // Code from a crawled docs URL is someone else's code: it is never run, only from a local docs folder.
  const local = block.anchor.rendition === "local-file";
  if (wantsRun && runnable && target && check !== "compile" && local) {
    if (language === "ts" || language === "js") {
      if (options.sandbox) return { tier: "ran", why: "run inside an OS sandbox that reaches only the recording proxy and writes only its run folder" };
      return { tier: compiledTs ? "compiled" : "static", why: NO_SANDBOX_NODE };
    }
    const envName = baseUrlEnvOf(sdk, call, input, options);
    if (envName && options.sandbox) return { tier: "ran", why: `run with ${envName} set to the target, inside a loopback-only OS sandbox` };
  }
  if (compiledTs) return { tier: "compiled", why: "type-checked against the SDK; nothing runs" };
  if (language === "go" && runnable && (wantsRun || check === "compile")) return { tier: "compiled", why: "built with go build against the local SDK; nothing runs" };
  if (!runnable) return { tier: "static", why: `${sdk.artifact} was not given by local path or as a Lockstep kit, so its code is never run (decision D4)` };
  if (!wantsRun) return { tier: "static", why: "--run was not given" };
  if (!target) return { tier: "static", why: "no target to send the snippet's requests to" };
  if (!local) return { tier: "static", why: "a snippet read from a docs URL is never run; only snippets in a local docs folder are" };
  if (!options.sandbox && baseUrlEnvOf(sdk, call, input, options)) return { tier: "static", why: NO_SANDBOX_PYTHON_GO };
  return { tier: "static", why: `the base URL of ${sdk.artifact} cannot be set from outside, so a run could leave the machine` };
}

/** Decides the strongest tier each block can be judged at (section 4.5) without running anything. */
export function planRuns(input: JudgeInput, options: RunOptions = {}): RunPlan[] {
  const sdks = sdkRefs(input);
  return requestBlocks(input).map(({ group, block }) => ({ group, block: block.id, ...planOf(input, block, options, sdks) }));
}

/* ------------------------------------------------------------------ Go wrapping and compiler messages */

/** Compiler messages that are findings about the page (design 4.5). Anything else, from the wrapping or not, is not. */
const GO_FINDING_MESSAGES: readonly RegExp[] = [
  /undefined: [A-Za-z_]\w*\.[A-Za-z_]\w*/,
  /\S+ undefined \(type .+ has no field or method .+\)/,
  /cannot range over/,
  /not enough arguments in call/,
  /too many arguments in call/,
  /cannot use .+ as .+ in argument/,
  /unknown field .+ in struct literal/,
];
/** Messages the wrapping causes, never a finding. */
const GO_WRAPPING_MESSAGES: readonly RegExp[] = [/declared and not used/, /imported and not used/, /undefined: [A-Za-z_]\w*$/, /missing return/];

/** The Go compiler lines that are findings, without the file prefix. */
export function goFindingMessages(stderr: string): string[] {
  const out: string[] = [];
  for (const raw of stderr.split("\n")) {
    const line = raw.replace(/^\S+\.go:\d+(:\d+)?:\s*/, "").trim();
    if (!line || GO_WRAPPING_MESSAGES.some((pattern) => pattern.test(line))) continue;
    if (GO_FINDING_MESSAGES.some((pattern) => pattern.test(line)) && !out.includes(line)) out.push(line);
  }
  return out;
}

const GO_IMPORT_BLOCK = /^\s*import\s*\(([\s\S]*?)\)\s*$/m;
const GO_IMPORT_LINE = /^\s*import\s+((?:[A-Za-z_.]\w*\s+)?"[^"]+")\s*$/m;

/** The import specs a Go fragment writes, and the fragment without them. */
export function splitGoImports(code: string): { imports: string[]; body: string } {
  const imports: string[] = [];
  let body = code;
  for (;;) {
    const block = GO_IMPORT_BLOCK.exec(body);
    if (block) {
      for (const spec of block[1]!.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("//"))) imports.push(spec);
      body = body.slice(0, block.index) + body.slice(block.index + block[0].length);
      continue;
    }
    const line = GO_IMPORT_LINE.exec(body);
    if (line) {
      imports.push(line[1]!.trim());
      body = body.slice(0, line.index) + body.slice(line.index + line[0].length);
      continue;
    }
    break;
  }
  return { imports, body };
}

/**
 * A Go fragment as a main package: a block with its own package clause is used as written; otherwise its lines go
 * in func main(), with the imports of the page's session (import lines of earlier blocks on the same page).
 */
export function wrapGo(code: string, sessionImports: readonly string[]): string {
  if (/^\s*package\s+\w+/m.test(code)) return code;
  const { imports, body } = splitGoImports(code);
  const all = [...new Set([...sessionImports, ...imports])];
  const importText = all.length ? `import (\n${all.map((spec) => `\t${spec}`).join("\n")}\n)\n\n` : "";
  // Declarations at the top level of the fragment (func, type) stay outside main.
  const lines = body.split("\n");
  const top: string[] = [];
  const inside: string[] = [];
  let depth = 0;
  let topLevel = false;
  for (const line of lines) {
    if (depth === 0) topLevel = /^(func|type)\s/.test(line);
    (topLevel ? top : inside).push(line);
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (depth < 0) depth = 0;
  }
  return `package main\n\n${importText}${top.join("\n")}\n\nfunc main() {\n${inside.join("\n")}\n}\n`;
}

function goModulePath(root: string): string | undefined {
  try {
    return /^module\s+(\S+)/m.exec(readFileSync(join(root, "go.mod"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ the runner */

/** The missing-symbol patterns of section 4.5: a failure that says the documented call does not exist. */
const MISSING_SYMBOL: Readonly<Partial<Record<LanguageId, RegExp>>> = {
  ts: /TypeError: .+ is not a function|TypeError: Cannot read properties of undefined/,
  js: /TypeError: .+ is not a function|TypeError: Cannot read properties of undefined/,
  python: /AttributeError|TypeError: .+ got an unexpected keyword argument/,
  go: /undefined: |has no field or method/,
};
// connect EPERM: the OS sandbox refused a connection the preload did not see.
const EGRESS = /LOCKSTEP_EGRESS_REFUSED|ProxyError|127\.0\.0\.1:9\b|Cannot connect to proxy|connect EPERM/;

function defaultPreload(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const js = join(here, "preload", "node.js");
  return existsSync(js) ? js : join(here, "preload", "node.ts");
}

/** Every credential name a block uses (its credential holes), so each gets the placeholder key. */
function credentialNames(block: DocBlock): string[] {
  return [...new Set(block.holes.filter((hole: Hole) => hole.kind === "credential" && hole.name && /^[A-Z_][A-Z0-9_]*$/.test(hole.name)).map((hole) => hole.name!))];
}

interface RunOutcome {
  result?: SpawnResult;
  /** Set when the run could not start: no toolchain, no SDK module. */
  skipped?: { reason: "toolchain-missing" | "sdk-not-runnable"; detail: string };
  /** Where the snippet was written, for the evidence. */
  file?: string;
}

function excerpt(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

export async function judgeRun(input: JudgeInput, options: RunOptions = {}): Promise<Observation> {
  const observation: Observation = { judge: "run", judged: [], notJudged: [], issues: [], claims: [] };
  const plans = planRuns(input, options);
  const blocks = new Map(requestBlocks(input).map(({ block }) => [block.id, block]));
  const target = input.target;
  const sdks = sdkRefs(input);
  const ctx = input.ctx;
  let scratch: string | undefined;
  const scratchDir = (): string => (scratch ??= options.scratch ?? ctx.workspace.scratch("docs-run"));
  let runs = 0;
  const sessionImports = new Map<string, string[]>();

  const judgeExchanges = (block: DocBlock, exchanges: readonly Exchange[], via: string): void => {
    for (const exchange of exchanges) {
      const reason = notSentReason(exchange);
      if (reason !== undefined) continue;
      for (const finding of target!.judge(exchange)) {
        const issue = issueOf(block, finding, exchange, target!, via);
        if (issue) observation.issues.push(issue);
      }
    }
  };

  for (const plan of plans) {
    const block = blocks.get(plan.block)!;
    if (block.language === "go") {
      const { imports } = splitGoImports(block.code);
      const page = block.contract.session ?? block.anchor.page;
      if (plan.tier !== "ran" && plan.tier !== "compiled") sessionImports.set(page, [...new Set([...(sessionImports.get(page) ?? []), ...imports])]);
    }
    // A run the snippet would get, refused because there is no OS sandbox: said, so the block is never silently skipped.
    if (plan.why === NO_SANDBOX_NODE || plan.why === NO_SANDBOX_PYTHON_GO) observation.notJudged.push({ block: block.id, reason: "sdk-not-runnable", detail: plan.why });
    if (plan.tier === "static") continue;

    if (plan.tier === "sent") {
      // A live target's reads are the live judge's: it decides credentials and reads the 404s.
      if (!target || target.kind === "live") continue;
      const fill = fillOf(block, input.set);
      for (const call of wireCalls(block)) {
        const sent = await target.send(call, { fill, holes: block.holes });
        if ("refused" in sent) {
          observation.notJudged.push({ block: block.id, reason: "not-executed", detail: sent.refused });
          continue;
        }
        observation.judged.push(block.id);
        judgeExchanges(block, [sent], call.via);
      }
      continue;
    }

    const call = sdkCalls(block)[0];
    const sdk = call ? sdkFor(call, sdks) : undefined;
    if (!call || !sdk || !sdk.root) continue;
    if (plan.tier === "compiled") {
      // TypeScript and JavaScript are type-checked by the SDK judge (judge/sdk-ts.ts), in process.
      if (block.language !== "go") continue;
      const page = block.contract.session ?? block.anchor.page;
      const outcome = await runGo(block, sdk, "build", sessionImports.get(page) ?? [], `${scratchDir()}/${runs++}`, options, ctx);
      sessionImports.set(page, [...new Set([...(sessionImports.get(page) ?? []), ...splitGoImports(block.code).imports])]);
      if (outcome.skipped) {
        observation.notJudged.push({ block: block.id, reason: outcome.skipped.reason, detail: outcome.skipped.detail });
        continue;
      }
      observation.judged.push(block.id);
      for (const message of goFindingMessages(outcome.result!.stderr)) {
        observation.issues.push({ kind: "sample-fails", blocks: [block.id], found: message, expected: "the sample builds against the SDK", evidence: [{ class: "compiled", source: sdk.artifact, file: block.anchor.page, ...(block.anchor.line ? { line: block.anchor.line } : {}), excerpt: excerpt(message) }], severity: "high" });
      }
      continue;
    }

    // ran
    if (!target) continue;
    const dir = `${scratchDir()}/${runs++}`;
    const mark = target.mark();
    let outcome: RunOutcome;
    try {
      outcome = await target.capture(async () => {
        if (block.language === "ts" || block.language === "js") return runNode(block, sdk, call, target, dir, options, ctx);
        if (block.language === "python") return runPython(block, sdk, baseUrlEnvOf(sdk, call, input, options)!, target, dir, options, ctx);
        const page = block.contract.session ?? block.anchor.page;
        return runGo(block, sdk, "run", sessionImports.get(page) ?? [], dir, options, ctx, { envName: baseUrlEnvOf(sdk, call, input, options)!, target });
      });
    } catch (error) {
      observation.notJudged.push({ block: block.id, reason: "sdk-not-runnable", detail: excerpt(error instanceof Error ? error.message : String(error)) });
      continue;
    }
    if (block.language === "go") {
      const page = block.contract.session ?? block.anchor.page;
      sessionImports.set(page, [...new Set([...(sessionImports.get(page) ?? []), ...splitGoImports(block.code).imports])]);
    }
    if (outcome.skipped) {
      observation.notJudged.push({ block: block.id, reason: outcome.skipped.reason, detail: outcome.skipped.detail });
      continue;
    }
    const result = outcome.result!;
    const exchanges = target.since(mark);
    const output = `${result.stderr}\n${result.stdout}`;
    if (exchanges.length === 0 && EGRESS.test(output)) {
      observation.notJudged.push({ block: block.id, reason: "egress-refused", detail: "the snippet tried to reach a host that is not the target, and the connection was refused" });
      continue;
    }
    if (result.exit !== 0 || result.timedOut) {
      const pattern = MISSING_SYMBOL[block.language!];
      const line = pattern ? output.split("\n").find((text) => pattern.test(text)) : undefined;
      if (line && !result.timedOut) {
        observation.judged.push(block.id);
        observation.issues.push({ kind: "sample-fails", blocks: [block.id], found: excerpt(line), expected: "the sample runs against the SDK", evidence: [{ class: "executed-result", source: sdk.artifact, file: block.anchor.page, ...(block.anchor.line ? { line: block.anchor.line } : {}), excerpt: excerpt(line) }], severity: "high" });
        judgeExchanges(block, exchanges, "run");
        continue;
      }
      if (exchanges.length === 0) {
        observation.notJudged.push({ block: block.id, reason: "sdk-not-runnable", detail: result.timedOut ? `the snippet did not finish in ${RUN_TIMEOUT_MS} ms` : excerpt(output) || `exit ${result.exit}` });
        continue;
      }
    }
    if (exchanges.length === 0) {
      observation.notJudged.push({ block: block.id, reason: "not-executed", detail: "the snippet ran and sent no request" });
      continue;
    }
    observation.judged.push(block.id);
    judgeExchanges(block, exchanges, "run");
  }
  observation.judged = [...new Set(observation.judged)];
  return observation;
}

/** Holes filled from --set by name or raw text; a credential hole gets the placeholder key. */
function fillOf(block: DocBlock, set: Readonly<Record<string, string>>): (hole: number) => string | undefined {
  return (index) => {
    const hole = block.holes[index];
    if (!hole) return undefined;
    if (hole.name !== undefined && Object.hasOwn(set, hole.name)) return set[hole.name];
    if (Object.hasOwn(set, hole.raw)) return set[hole.raw];
    return hole.kind === "credential" ? PLACEHOLDER_KEY : undefined;
  };
}

/** A PR 5 finding on a recorded exchange as a docs issue: mapped to the v1 kind when there is one. */
function issueOf(block: DocBlock, finding: Finding, exchange: Exchange, target: DocsTarget, via: string): DocsIssue | undefined {
  const kind = docsKindOf(finding);
  if (!kind) return undefined;
  // PATCH is a partial update: a body that leaves out the create schema's required fields is not drift (the
  // static spec judge applies the same rule).
  if (kind === "missing-required" && finding.code === "LS-REQ-BODY-SCHEMA" && exchange.request.method.toUpperCase() === "PATCH") return undefined;
  const evidence: Evidence = { class: "executed-wire", source: target.kind === "live" ? "api" : "standin", file: target.baseUrl, exchange: exchange.seq, excerpt: excerpt(`${via}: ${exchange.request.method} ${exchange.request.path} -> ${exchange.response?.status ?? "no answer"}; ${finding.claim}`) };
  return {
    kind,
    blocks: [block.id],
    ...(finding.operationKey ? { operation: finding.operationKey as DocsIssue["operation"] } : {}),
    found: finding.claim,
    evidence: [evidence],
    severity: finding.severity === "critical" ? "high" : finding.severity,
  };
}

async function runNode(block: DocBlock, sdk: SdkRef, call: SdkCall, target: DocsTarget, runDir: string, options: RunOptions, ctx: JudgeInput["ctx"]): Promise<RunOutcome> {
  if (!options.sandbox) return { skipped: { reason: "sdk-not-runnable", detail: NO_SANDBOX_NODE } };
  const node = ctx.spawn.which("node");
  if (!node) return { skipped: { reason: "toolchain-missing", detail: "node was not found on the PATH" } };
  mkdirSync(join(runDir, "node_modules"), { recursive: true });
  // The real path: the profile and Node's permission model both compare resolved paths (/var is /private/var on macOS).
  const dir = realpathSync(runDir);
  const packageName = sdk.packageName ?? call.package;
  const link = join(dir, "node_modules", ...packageName.split("/"));
  mkdirSync(dirname(link), { recursive: true });
  if (!existsSync(link)) symlinkSync(sdk.root!, link, "dir");
  let code = block.code;
  if (block.language === "ts") {
    const ts = (await import("typescript")).default;
    code = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false } }).outputText;
  }
  const file = join(dir, "snippet.mjs");
  writeFileSync(file, code);
  writeFileSync(join(dir, ".lockstep-preload.json"), JSON.stringify({ apiHosts: target.apiHosts, baseUrl: target.baseUrl }));
  const env: Record<string, string> = { HTTP_PROXY: CLOSED_PROXY, HTTPS_PROXY: CLOSED_PROXY, ALL_PROXY: CLOSED_PROXY, NO_PROXY: "127.0.0.1,localhost" };
  for (const name of credentialNames(block)) env[name] = PLACEHOLDER_KEY;
  env.HOME = dir;
  env.TMPDIR = dir;
  const preload = realpathSync(options.preload ?? defaultPreload());
  // The boundary is the profile; Node's permission model stays as a second layer (it names a refused child process
  // or write plainly); the preload only sends API hosts to the proxy.
  const policy = nodeSandboxPolicy({ dir, node, preload, sdkRoot: sdk.root!, baseUrl: target.baseUrl });
  const permission = ["--permission", "--allow-fs-read=*", `--allow-fs-write=${dir}`, "--allow-net", "--no-warnings=ExperimentalWarning"];
  const result = await sandboxed(ctx, options.sandbox, policy, node, [...permission, "--import", preload, file], { cwd: dir, env, timeoutMs: RUN_TIMEOUT_MS });
  return { result, file };
}

/**
 * The profile of a Node snippet run: the proxy's loopback port only, writes in the run folder only, reads of the
 * system, Node's own install, the preload and the SDK only, and no child process. `dir` is a real path.
 */
export function nodeSandboxPolicy(run: { dir: string; node: string; preload: string; sdkRoot: string; baseUrl: string }): SandboxPolicy {
  const nodeReal = realpathSync(run.node);
  const preload = realpathSync(run.preload);
  return {
    ports: loopbackPorts(run.baseUrl),
    write: [run.dir],
    read: [run.dir, dirname(dirname(nodeReal)), ...sdkReadPaths(realpathSync(run.sdkRoot))],
    readFiles: [preload, ...packageJsonsAbove(dirname(preload))],
    exec: [...new Set([run.node, nodeReal])],
  };
}

/** The package.json files Node reads to learn a file's module type: one per parent folder. */
function packageJsonsAbove(folder: string): string[] {
  const out: string[] = [];
  for (let at = folder; ; at = dirname(at)) {
    out.push(join(at, "package.json"));
    if (dirname(at) === at) return out;
  }
}

/**
 * What a snippet reads of the SDK: its folder, the node_modules folders Node's resolution walks up to from it (an
 * SDK in a workspace finds its dependencies there), and the pnpm store a linked dependency points into.
 */
export function sdkReadPaths(root: string): string[] {
  const out = new Set<string>([root]);
  for (let at = dirname(root); ; at = dirname(at)) {
    const modules = join(at, "node_modules");
    if (existsSync(modules)) out.add(realpathSync(modules));
    if (dirname(at) === at) break;
  }
  const modules = join(root, "node_modules");
  const entries = (folder: string): string[] => {
    try {
      return readdirSync(folder);
    } catch {
      return [];
    }
  };
  for (const name of entries(modules)) {
    const paths = name.startsWith("@") ? entries(join(modules, name)).map((inner) => join(modules, name, inner)) : [join(modules, name)];
    for (const path of paths) {
      try {
        if (!lstatSync(path).isSymbolicLink()) continue;
        const real = realpathSync(path);
        const store = real.indexOf(`${sep}node_modules${sep}.pnpm${sep}`);
        out.add(store >= 0 ? real.slice(0, store + `${sep}node_modules${sep}.pnpm`.length) : real);
      } catch {
        // A dangling link: nothing to read.
      }
    }
  }
  return [...out];
}

async function runPython(block: DocBlock, sdk: SdkRef, envName: string, target: DocsTarget, dir: string, options: RunOptions, ctx: JudgeInput["ctx"]): Promise<RunOutcome> {
  if (!options.sandbox) return { skipped: { reason: "sdk-not-runnable", detail: "no OS network sandbox on this machine: a Python snippet is not run" } };
  const python = ctx.spawn.which("python3");
  if (!python) return { skipped: { reason: "toolchain-missing", detail: "python3 was not found on the PATH" } };
  mkdirSync(dir, { recursive: true });
  const venv = join(dir, "venv");
  // The SDK's dependencies come from the interpreter's own site packages; nothing is installed or downloaded.
  const made = await ctx.spawn.run(python, ["-m", "venv", "--system-site-packages", "--without-pip", venv], { cwd: dir, timeoutMs: RUN_TIMEOUT_MS });
  if (made.exit !== 0) return { skipped: { reason: "toolchain-missing", detail: excerpt(made.stderr) || "python3 -m venv failed" } };
  const venvPython = join(venv, "bin", "python");
  const site = await ctx.spawn.run(venvPython, ["-I", "-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"], { cwd: dir, timeoutMs: RUN_TIMEOUT_MS });
  const purelib = site.stdout.trim();
  if (site.exit !== 0 || !purelib) return { skipped: { reason: "toolchain-missing", detail: "the venv has no site-packages" } };
  mkdirSync(purelib, { recursive: true });
  const roots = [sdk.root!, ...(existsSync(join(sdk.root!, "src")) ? [join(sdk.root!, "src")] : [])];
  writeFileSync(join(purelib, "lockstep-sdk.pth"), `${roots.join("\n")}\n`);
  const file = join(dir, "snippet.py");
  writeFileSync(file, block.code);
  const env: Record<string, string> = { [envName]: target.baseUrl, HTTP_PROXY: CLOSED_PROXY, HTTPS_PROXY: CLOSED_PROXY, ALL_PROXY: CLOSED_PROXY, http_proxy: CLOSED_PROXY, https_proxy: CLOSED_PROXY, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
  for (const name of credentialNames(block)) env[name] = PLACEHOLDER_KEY;
  env.HOME = dir;
  const result = await sandboxed(ctx, options.sandbox, { ports: loopbackPorts(target.baseUrl) }, venvPython, [file], { cwd: dir, env, timeoutMs: RUN_TIMEOUT_MS });
  return { result, file };
}

async function runGo(
  block: DocBlock,
  sdk: SdkRef,
  mode: "build" | "run",
  sessionImports: readonly string[],
  dir: string,
  options: RunOptions,
  ctx: JudgeInput["ctx"],
  live?: { envName: string; target: DocsTarget },
): Promise<RunOutcome> {
  if (mode === "run" && !options.sandbox) return { skipped: { reason: "sdk-not-runnable", detail: "no OS network sandbox on this machine: a Go snippet is not run" } };
  const go = ctx.spawn.which("go");
  if (!go) return { skipped: { reason: "toolchain-missing", detail: "go was not found on the PATH" } };
  const module = goModulePath(sdk.root!);
  if (!module) return { skipped: { reason: "sdk-not-runnable", detail: `${sdk.artifact} has no go.mod with a module line` } };
  mkdirSync(dir, { recursive: true });
  // A module path ending in /vN (github.com/stripe/stripe-go/v87) needs a vN version in require; v0.0.0 is a go.mod error.
  const major = /\/v(\d+)$/.exec(module)?.[1];
  const version = major && Number(major) >= 2 ? `v${major}.0.0` : "v0.0.0";
  writeFileSync(join(dir, "go.mod"), `module lockstep.snippet/docs\n\ngo 1.21\n\nrequire ${module} ${version}\n\nreplace ${module} => ${sdk.root}\n`);
  const file = join(dir, "main.go");
  writeFileSync(file, wrapGo(block.code, sessionImports));
  const env: Record<string, string> = {
    CGO_ENABLED: "0",
    GOCACHE: options.goCache ?? join(dirname(dir), "gocache"),
    GOPATH: join(dirname(dir), "gopath"),
    // Nothing is downloaded: the SDK comes from the replace directive, its dependencies from the module cache or not at all.
    GOPROXY: "off",
    GOTOOLCHAIN: "local",
    GONOSUMDB: "*",
    HTTP_PROXY: CLOSED_PROXY,
    HTTPS_PROXY: CLOSED_PROXY,
    ALL_PROXY: CLOSED_PROXY,
    NO_PROXY: "127.0.0.1,localhost",
  };
  if (live) env[live.envName] = live.target.baseUrl;
  for (const name of credentialNames(block)) env[name] = PLACEHOLDER_KEY;
  // -mod=mod goes on the command line: GOFLAGS is in ENV_NEVER and is never set for a child.
  const args = mode === "build" ? ["build", "-mod=mod", "-gcflags=-e", "-o", join(dir, "snippet.bin"), "."] : ["run", "-mod=mod", "."];
  // go build compiles and runs nothing of the snippet; go run executes it, so only that runs inside the sandbox.
  const result = mode === "run"
    ? await sandboxed(ctx, options.sandbox!, { ports: live ? loopbackPorts(live.target.baseUrl) : [] }, go, args, { cwd: dir, env: { ...env, HOME: dir }, timeoutMs: RUN_TIMEOUT_MS })
    : await ctx.spawn.run(go, args, { cwd: dir, env, timeoutMs: RUN_TIMEOUT_MS * 4 });
  if (mode === "build" && result.exit !== 0 && goFindingMessages(result.stderr).length === 0 && /cannot find module|missing go.sum entry|module lookup disabled|no required module/.test(result.stderr)) {
    return { skipped: { reason: "sdk-not-runnable", detail: excerpt(result.stderr) } };
  }
  return { result, file };
}

/** A snippet's child process, always inside the OS sandbox under its policy: there is no unsandboxed path. */
function sandboxed(ctx: JudgeInput["ctx"], sandbox: SnippetSandbox, policy: SandboxPolicy, command: string, args: string[], init: Parameters<JudgeInput["ctx"]["spawn"]["run"]>[2]): ReturnType<JudgeInput["ctx"]["spawn"]["run"]> {
  const [wrapper, ...rest] = sandboxArgv(sandbox, policy, command, args);
  return ctx.spawn.run(wrapper, rest, init);
}

export const runJudge: Judge = { id: "run", run: (input) => judgeRun(input) };
