/**
 * The kit's README and quickstart fences as a subject: every example a reader would paste is run
 * once, as one call window, and what it sent is recorded like any other subject's request.
 * Ported from src/docs-run.ts (today's claim 4), which a later stage deletes.
 *
 * Scope (cut C8): shell fences that are curl or the kit's own CLI, TypeScript (and JavaScript)
 * fences, Python fences. No Go fences, no vendor docs sites.
 *
 * A fence never reaches a third party: the kit's clients and CLI are pointed at the session through
 * the env names the surface manifest gives, and a curl fence is run only when every URL in it is
 * the API's own base URL, which is rewritten to the session. A curl option outside the small
 * known set is not run at all.
 *
 * `SubjectCall.operationKey` is fenceKey(fence); `input` is not read. A fence that sends no
 * request is not-provable.
 *
 * A kit with examples/catalog.yaml (the contract docs renderer) proves its fences through parity (design-pr7 seam
 * S5-3): a fence marked `<!-- example: <id> <lang> -->` is an excerpt of a tested example program, so the subject
 * runs that program's example on the session (src/parity/fences.ts) instead of the excerpt, once its text is the
 * example's. A curl fence still runs as written. A fence marked `<!-- static: <kind> -->` is not an example.
 */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { CATALOG_FILE } from "../examples/catalog.js";
import { pythonArgv } from "../python-floor.js";
import type { SpawnResult } from "../runtime/spawn.js";
import type { JsonValue } from "../source/json.js";
import { readSurfaceManifest, type SurfaceManifestV2, type SurfaceName } from "../surface/manifest.js";
import { strictTypeErrors } from "../typecheck.js";
import type { FenceRunner } from "../parity/fences.js";
import type { EvidenceRecord } from "../targets/types.js";
import type { Outcome } from "../wirekit/protocol.js";
import { DOCS_ID, FAKE_CREDENTIAL, clip as clipTo, words as wordsTo } from "./text.js";
import type { DocsFence, DocsSubject, NotProvable, SubjectCall, SubjectDeps, SubjectResult, SubjectSource, SubjectSpec, Unbound } from "./types.js";

/** The kit files whose fences are examples. The README holds the quickstart; the others are read when a kit has them. */
export const DOCS_FILES: readonly string[] = ["README.md", "QUICKSTART.md", "quickstart.md"];

/** Spec-authored prose the README quotes. Its fences are the provider's, never executed. */
export const VERBATIM_START = "<!-- verbatim:start -->";
export const VERBATIM_END = "<!-- verbatim:end -->";

const SHELL_LANGS = new Set(["sh", "shell", "bash", "console", "zsh"]);
const TS_LANGS = new Set(["ts", "typescript", "js", "javascript"]);
const FENCE_TIMEOUT_MS = 20_000;
const PYTHON_TIMEOUT_MS = 60_000;
const DETAIL_LIMIT = 2_000;

export function fenceKey(fence: Pick<DocsFence, "file" | "line">): string {
  return `${fence.file}:${fence.line}`;
}

/* ----------------------------------------------------------------- parse */

interface RawFence {
  file: string;
  /** 1-based line of the opening fence. */
  line: number;
  /** As written, lower case; "" for a fence with no language. */
  lang: string;
  body: string;
  /** Marked `<!-- setup -->`: runs before every later fence of its language that builds no client of its own. */
  setup: boolean;
  /** The include marker on the line before it, when it has one. */
  mark?: FenceMark;
}

/** `<!-- example: <id> <lang> -->`: the fence is the tagged text of a tested example. `<!-- static: <kind> [<id>] -->`: a static kind the fence lint checks. */
export type FenceMark = { kind: "example"; id: string; lang: string } | { kind: "static"; what: string };

/** The marker as the generator's fence lint reads it (src/surfaces/docs/lint.ts); an example marker without its language is none. */
function markOf(text: string): FenceMark | undefined {
  const marker = /^<!--\s*(example|static):\s*(.*?)\s*-->$/.exec(text);
  if (!marker) return undefined;
  const [first, second] = marker[2]!.split(/\s+/).filter(Boolean);
  if (marker[1] === "static") return { kind: "static", what: first ?? "" };
  return first && second ? { kind: "example", id: first, lang: second } : undefined;
}

/** Every fence of a markdown text outside verbatim blocks, with the line it opens on. */
function scanFences(file: string, markdown: string): RawFence[] {
  const out: RawFence[] = [];
  let verbatim = false;
  let open: { lang: string; line: number; body: string[]; setup: boolean; mark: FenceMark | undefined } | undefined;
  let lastText = "";
  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    if (open) {
      if (/^```\s*$/.test(line)) {
        out.push({ file, line: open.line, lang: open.lang, body: `${open.body.join("\n")}\n`, setup: open.setup, ...(open.mark ? { mark: open.mark } : {}) });
        open = undefined;
        lastText = "";
      } else open.body.push(line);
      continue;
    }
    if (verbatim) {
      if (line.includes(VERBATIM_END)) verbatim = false;
      continue;
    }
    if (line.includes(VERBATIM_START)) {
      verbatim = !line.slice(line.indexOf(VERBATIM_START)).includes(VERBATIM_END);
      continue;
    }
    const fence = /^```([A-Za-z0-9]*)\s*$/.exec(line);
    if (fence) open = { lang: (fence[1] ?? "").toLowerCase(), line: index + 1, body: [], setup: /<!--\s*setup\s*-->$/.test(lastText), mark: markOf(lastText) };
    else if (line.trim()) lastText = line.trim();
  }
  return out;
}

function family(lang: string): "sh" | "ts" | "python" | undefined {
  if (SHELL_LANGS.has(lang)) return "sh";
  if (TS_LANGS.has(lang)) return "ts";
  if (lang === "python") return "python";
  return undefined;
}

/** POSIX-ish words: single quotes literal, double quotes and bare words expand $NAME, a backslash outside quotes keeps the next character (`'isn'\''t'` is one word). */
export function shellWords(line: string, env: Readonly<Record<string, string | undefined>>): string[] {
  const words: string[] = [];
  let current = "";
  let started = false;
  const expand = (text: string) => text.replace(/\$(\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (_m, _all, braced: string | undefined, bare: string | undefined) => env[braced ?? bare ?? ""] ?? "");
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (char === "'") {
      const end = line.indexOf("'", index + 1);
      if (end < 0) throw new Error("unterminated single quote");
      current += line.slice(index + 1, end);
      index = end;
      started = true;
    } else if (char === '"') {
      let end = index + 1;
      let raw = "";
      while (end < line.length && line[end] !== '"') {
        if (line[end] === "\\" && end + 1 < line.length) {
          raw += line[end + 1];
          end += 2;
          continue;
        }
        raw += line[end];
        end += 1;
      }
      if (end >= line.length) throw new Error("unterminated double quote");
      current += expand(raw);
      index = end;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(current);
      current = "";
      started = false;
    } else if (char === "\\" && index + 1 < line.length) {
      current += line[index + 1];
      index += 1;
      started = true;
    } else {
      let end = index;
      while (end < line.length && !/[\s'"\\]/.test(line[end]!)) end += 1;
      if (end === index) end += 1;
      current += expand(line.slice(index, end));
      index = end - 1;
      started = true;
    }
  }
  if (started) words.push(current);
  return words;
}

/** The command a shell fence runs, minus a leading `$ ` prompt and line continuations. Empty for a comment-only fence. */
function shellCommand(body: string): string {
  return body
    .split("\n")
    .map((line) => line.replace(/^\$\s+/, "").trim())
    .filter((line) => line && !line.startsWith("#"))
    .join(" ")
    .replace(/\\\s+/g, " ");
}

const SHELL_SETUP = /^(?:(?:npm (?:install|i)|pnpm (?:add|install)|yarn add|bun add|pip3? install|python3? -m pip install|uv (?:pip install|add))(?:\s|$)|export [A-Za-z_][A-Za-z0-9_]*=)/;

/** A fence of install and export lines only: setup, never an example. */
function shellSetupOnly(body: string): boolean {
  const lines = body.split("\n").map((line) => line.replace(/^\$\s+/, "").trim()).filter((line) => line && !line.startsWith("#"));
  return lines.every((line) => SHELL_SETUP.test(line));
}

function labeledUnrunnable(body: string): boolean {
  return /(^|\n)\s*(\/\/|#)\s*unrunnable\b/i.test(body);
}

function isExample(fence: RawFence): boolean {
  const lang = family(fence.lang);
  if (!lang || fence.setup || fence.mark?.kind === "static") return false;
  return lang !== "sh" || !shellSetupOnly(fence.body);
}

/**
 * The JSON fence that documents this example's output. Sibling fences in other languages may sit
 * between the example and its output (TS, Python, then one Output block); another example of the
 * same language, a setup fence or a Go fence ends the search.
 */
function documentedAfter(fences: readonly RawFence[], index: number): JsonValue | undefined {
  const mine = family(fences[index]!.lang);
  for (let i = index + 1; i < fences.length; i += 1) {
    const next = fences[i]!;
    if (next.lang === "json") {
      try {
        return JSON.parse(next.body) as JsonValue;
      } catch {
        return undefined;
      }
    }
    if (next.setup || next.lang === "go" || (isExample(next) && family(next.lang) === mine)) break;
  }
  return undefined;
}

interface KitDocs {
  examples: Array<{ fence: DocsFence; raw: RawFence }>;
  /** The latest setup fence before each example of its language, by fenceKey. */
  prelude: Map<string, string>;
}

function readDocs(kitDir: string): KitDocs {
  const examples: KitDocs["examples"] = [];
  const prelude = new Map<string, string>();
  for (const file of DOCS_FILES) {
    const path = join(kitDir, file);
    if (!existsSync(path)) continue;
    const fences = scanFences(file, readFileSync(path, "utf8"));
    const setup = new Map<string, string>();
    for (const [index, raw] of fences.entries()) {
      const lang = family(raw.lang);
      if (!lang) continue;
      if (raw.setup) {
        if (lang !== "sh") setup.set(lang, raw.body);
        continue;
      }
      if (!isExample(raw)) continue;
      const documented = documentedAfter(fences, index);
      const fence: DocsFence = { file, line: raw.line, lang, code: raw.body, ...(documented !== undefined ? { documentedOutput: documented } : {}) };
      examples.push({ fence, raw });
      const before = setup.get(lang);
      if (before !== undefined) prelude.set(fenceKey(fence), before);
    }
  }
  return { examples, prelude };
}

/** The example fences of a kit's README and quickstart, with file and line. Setup, install, output and Go fences are not examples. */
export function docsFences(kitDir: string): DocsFence[] {
  return readDocs(kitDir).examples.map((row) => row.fence);
}

/** Every fence with a language in a kit's README and quickstart (outside verbatim blocks), with its marker: what parity's fence check reads. */
export function markedFences(kitDir: string): Array<{ file: string; line: number; lang: string; code: string; mark?: FenceMark }> {
  const out: Array<{ file: string; line: number; lang: string; code: string; mark?: FenceMark }> = [];
  for (const file of DOCS_FILES) {
    const path = join(kitDir, file);
    if (!existsSync(path)) continue;
    for (const raw of scanFences(file, readFileSync(path, "utf8"))) {
      if (raw.lang) out.push({ file, line: raw.line, lang: raw.lang, code: raw.body, ...(raw.mark ? { mark: raw.mark } : {}) });
    }
  }
  return out;
}

/* ------------------------------------------------------------------- run */

type Ran = { outcome: Outcome } | { failed: Extract<NotProvable, "load-failed" | "no-binding" | "toolchain-missing">; detail: string };

const clip = (text: string): string => clipTo(text, DETAIL_LIMIT);
const words = (error: unknown): string => wordsTo(error, DETAIL_LIMIT);

/** The last JSON value an example printed. */
function lastJson(text: string): unknown {
  const trimmed = text.trim();
  if (/^("|'|null|true|false|-?\d)/.test(trimmed)) {
    try {
      return JSON.parse(trimmed);
    } catch {
      /* look for an object or array below */
    }
  }
  const brace = trimmed.indexOf("{");
  const bracket = trimmed.indexOf("[");
  const start = brace === -1 ? bracket : bracket === -1 ? brace : Math.min(brace, bracket);
  if (start < 0) throw new Error("example printed no JSON");
  return JSON.parse(trimmed.slice(start));
}

/** What a finished example process says: its printed JSON, or the failure in the example's own words. */
function outcomeOf(result: SpawnResult, what: string): Outcome {
  if (result.timedOut) return { kind: "error", error: { className: "DocsTimeout", isSdkError: false, message: `${what} did not finish in time` } };
  if (result.exit !== 0) {
    return { kind: "error", error: { className: `exit:${result.exit ?? result.signal ?? "none"}`, isSdkError: true, message: clip(result.stderr) || clip(result.stdout) || `${what} failed` } };
  }
  try {
    return { kind: "value", value: lastJson(result.stdout) };
  } catch (error) {
    return { kind: "error", error: { className: "DocsOutput", isSdkError: false, message: words(error) } };
  }
}

/** The fence builds its own client, so a setup fence must not be prepended. */
function constructsClient(lang: "ts" | "python", body: string, className: string | undefined): boolean {
  if (!className) return false;
  return lang === "python" ? new RegExp(`\\b(Async)?${className}\\(`).test(body) : new RegExp(`new\\s+${className}\\(`).test(body);
}

/** curl options a docs fence may use. Anything else is not run: an unknown option could read a file or reach another host. */
const CURL_FLAGS = new Set(["-s", "--silent", "-S", "--show-error", "-f", "--fail", "-i", "--include", "-g", "--globoff", "-G", "--get", "--compressed", "-L", "--location"]);
const CURL_VALUE_FLAGS = new Set(["-X", "--request", "-H", "--header", "-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--json", "-u", "--user", "-A", "--user-agent", "--url"]);
const CURL_DATA_FLAGS = new Set(["-d", "--data", "--data-binary", "--data-urlencode", "--json"]);

/**
 * The argv of a curl fence with the API's base URL rewritten to the session, or why it is not run.
 * Every URL must be the API's own (the manifest's base URL, or the session itself after expanding
 * the kit's base URL variable); a data value that names a file (`@path`) is refused.
 */
export function curlArgv(command: readonly string[], apiBaseUrl: string, sessionBaseUrl: string): { argv: string[] } | { refused: string } {
  const api = apiBaseUrl.replace(/\/+$/, "");
  const session = sessionBaseUrl.replace(/\/+$/, "");
  const origin = new URL(session).origin;
  const argv: string[] = [];
  let urls = 0;
  const url = (word: string): string | undefined => {
    const moved = api && (word === api || word.startsWith(`${api}/`) || word.startsWith(`${api}?`)) ? `${session}${word.slice(api.length)}` : word;
    try {
      return /^https?:\/\//i.test(moved) && new URL(moved).origin === origin ? moved : undefined;
    } catch {
      return undefined;
    }
  };
  for (let index = 1; index < command.length; index += 1) {
    const word = command[index]!;
    if (CURL_FLAGS.has(word)) {
      argv.push(word);
      continue;
    }
    if (CURL_VALUE_FLAGS.has(word)) {
      const value = command[index + 1];
      if (value === undefined) return { refused: `curl option ${word} has no value` };
      index += 1;
      if (CURL_DATA_FLAGS.has(word) && value.startsWith("@")) return { refused: `curl option ${word} reads a file (${value}); the example was not run` };
      if (word === "--url") {
        const target = url(value);
        if (!target) return { refused: `the curl example addresses ${value}, not the API's base URL ${api || "(none)"}; it was not run` };
        urls += 1;
        argv.push(word, target);
      } else argv.push(word, value);
      continue;
    }
    if (word.startsWith("-")) return { refused: `curl option ${word} is not one a docs example is run with` };
    const target = url(word);
    if (!target) return { refused: `the curl example addresses ${word}, not the API's base URL ${api || "(none)"}; it was not run` };
    urls += 1;
    argv.push(target);
  }
  if (urls === 0) return { refused: "the curl example names no URL" };
  // Never follow a redirect off the session, never hang the run.
  return { argv: ["--max-time", "20", "--max-redirs", "0", "--proto", "=http", ...argv] };
}

/** Runs a script the way a reader would after installing the kit: the import root on sys.path, nothing else of the kit. */
const PYTHON_RUNNER = "import runpy, sys\nsys.path.insert(0, sys.argv[1])\nrunpy.run_path(sys.argv[2], run_name='__main__')\n";

/* --------------------------------------------------------------- subject */

interface Plan {
  fence: DocsFence;
  key: string;
  runner?: "curl" | "cli" | "ts" | "python" | "parity";
  /** The example a catalog kit's fence includes, run by parity's driver for its language. */
  include?: { id: string; lang: string };
  body: string;
  command: string;
  unbound?: Unbound;
}

/** Each fence is one call window. A fence that sends no request is not-provable. */
export function docsSubject(kitDir: string, deps: SubjectDeps, source: Extract<SubjectSource, "generated" | "committed"> = "generated"): DocsSubject {
  const kit = resolve(kitDir);
  const { runtime, session } = deps;
  const docs = readDocs(kit);
  let manifest: SurfaceManifestV2 | undefined;
  let unreadable = "";
  try {
    manifest = readSurfaceManifest(kit).manifest;
  } catch (error) {
    unreadable = words(error);
  }
  const token = deps.credential ?? FAKE_CREDENTIAL;
  const bin = manifest?.packages.cli?.bin;
  /** The names a surface documents for its base URL and credential, pointed at the session. */
  const envOf = (surface: SurfaceName): Record<string, string> => {
    const names = manifest?.env[surface];
    return { ...(names?.baseUrl ? { [names.baseUrl]: session.baseUrl } : {}), ...(names?.credential ? { [names.credential]: token } : {}) };
  };
  const classOf = { ts: manifest?.packages.ts?.clientExport, python: manifest?.packages.python?.clientClass };
  // S5-3: a kit with an example catalog proves its fences through parity.
  const catalogKit = existsSync(join(kit, CATALOG_FILE));

  const plans = new Map<string, Plan>();
  for (const { fence, raw } of docs.examples) {
    const key = fenceKey(fence);
    const plan: Plan = { fence, key, body: fence.code, command: "" };
    const cannot = (reason: NotProvable, detail: string): void => {
      plan.unbound = { reason, detail };
    };
    if (!manifest) cannot("load-failed", `the kit has no readable surface manifest: ${unreadable}`);
    else if (catalogKit && raw.mark?.kind === "example" && raw.mark.lang !== "curl") {
      plan.runner = "parity";
      plan.include = { id: raw.mark.id, lang: raw.mark.lang };
    } else if (catalogKit && !raw.mark) cannot("no-binding", "the fence is not an include of a tested example (LS-PARITY-FENCE): a kit with examples/catalog.yaml marks each example fence <!-- example: <id> <lang> -->");
    else if (labeledUnrunnable(fence.code)) cannot("no-binding", "the example is labeled unrunnable");
    else if (fence.lang === "sh") {
      plan.command = shellCommand(fence.code);
      let first: string | undefined;
      try {
        first = shellWords(plan.command, {})[0];
      } catch (error) {
        cannot("no-binding", `the shell example does not parse: ${words(error)}`);
      }
      if (plan.unbound) {
        /* said above */
      } else if (first === "curl") {
        plan.runner = "curl";
        if (!runtime.spawn.which("curl")) cannot("toolchain-missing", "curl is not on the PATH Lockstep gives child processes");
      } else if (bin && first === bin && manifest.packages.cli) plan.runner = "cli";
      else cannot("no-binding", `the shell example does not start with curl${bin ? ` or ${bin}` : ""}`);
    } else {
      const lang = fence.lang;
      plan.runner = lang;
      const prelude = constructsClient(lang, fence.code, classOf[lang]) ? undefined : docs.prelude.get(key);
      plan.body = prelude ? `${prelude.trimEnd()}\n${fence.code}` : fence.code;
      if (!manifest.packages[lang]) cannot("no-binding", `the kit's surface manifest names no ${lang} package`);
      else if (lang === "python" && !runtime.spawn.which("uv")) cannot("toolchain-missing", "uv is not on the PATH Lockstep gives child processes");
    }
    plans.set(key, plan);
  }

  let made = 0;
  const workDir = (): string => {
    const dir = join(deps.scratch, `fence-${String(++made).padStart(3, "0")}`);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  /** A HOME of the run's own, so a CLI never reads a profile the user saved. */
  const home = (): string => {
    const dir = join(deps.scratch, "home");
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  async function runCurl(plan: Plan): Promise<Ran> {
    const env = envOf("cli");
    const checked = curlArgv(shellWords(plan.command, env), manifest!.api.baseUrl, session.baseUrl);
    if ("refused" in checked) return { failed: "no-binding", detail: checked.refused };
    const result = await runtime.spawn.run("curl", checked.argv, { cwd: workDir(), timeoutMs: FENCE_TIMEOUT_MS, env: { HOME: home() } });
    return { outcome: outcomeOf(result, "curl") };
  }

  async function runCli(plan: Plan): Promise<Ran> {
    const env = envOf("cli");
    const argv = shellWords(plan.command, env).slice(1);
    const entry = join(kit, manifest!.packages.cli!.entry);
    if (!existsSync(entry)) return { failed: "load-failed", detail: `the kit has no ${manifest!.packages.cli!.entry}` };
    const result = await runtime.spawn.run(process.execPath, [entry, ...argv], { cwd: workDir(), timeoutMs: FENCE_TIMEOUT_MS, env: { ...env, HOME: home() } });
    return { outcome: outcomeOf(result, bin ?? "the CLI") };
  }

  async function runTs(plan: Plan): Promise<Ran> {
    const cwd = workDir();
    const name = manifest!.packages.ts!.name;
    // package.json first: NodeNext reads `type` to decide whether the example may top level await.
    writeFileSync(join(cwd, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
    // The documented import is the kit's own package name. Link the kit where a local-path install
    // would put it, so Node and the compiler resolve the exports map the kit ships.
    const link = join(cwd, "node_modules", ...name.split("/"));
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(kit, link, "dir");
    writeFileSync(join(cwd, "example.ts"), `${plan.body.trim()}\n`);
    const errors = strictTypeErrors(cwd, ["example.ts"]);
    if (!errors) return { failed: "load-failed", detail: "strict typecheck unavailable: node ambient types did not resolve, so the example was not run" };
    // Errors inside the kit belong to the kit's own typecheck. This subject owns the example.
    const first = errors.find((row) => row.file === "example.ts");
    if (first) return { failed: "load-failed", detail: `the example does not typecheck: ${plan.fence.file}:${plan.fence.line} (example line ${first.line}) ${first.message}` };
    const js = ts.transpileModule(readFileSync(join(cwd, "example.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }, fileName: "example.ts" }).outputText;
    writeFileSync(join(cwd, "example.js"), js);
    const result = await runtime.spawn.run(process.execPath, [join(cwd, "example.js")], { cwd, timeoutMs: FENCE_TIMEOUT_MS, env: { ...envOf("ts"), HOME: home() } });
    return { outcome: outcomeOf(result, "the TypeScript example") };
  }

  async function runPython(plan: Plan): Promise<Ran> {
    const cwd = workDir();
    const pyproject = existsSync(join(kit, "pyproject.toml")) ? readFileSync(join(kit, "pyproject.toml"), "utf8") : "";
    const floor = /requires-python = ">=(3\.\d+)"/.exec(pyproject)?.[1];
    if (!floor) return { failed: "load-failed", detail: "pyproject.toml has no readable requires-python floor" };
    const script = join(cwd, "example.py");
    writeFileSync(script, `${plan.body.trim()}\n`);
    const py = pythonArgv(floor);
    const root = join(kit, manifest!.packages.python!.importRoot);
    const result = await runtime.spawn.run(py.command, [...py.args, "-B", "-c", PYTHON_RUNNER, root, script], { cwd, timeoutMs: PYTHON_TIMEOUT_MS, env: envOf("python") });
    return { outcome: outcomeOf(result, "the Python example") };
  }

  const run = (plan: Plan): Promise<Ran> => (plan.runner === "curl" ? runCurl(plan) : plan.runner === "cli" ? runCli(plan) : plan.runner === "ts" ? runTs(plan) : runPython(plan));

  /** Runs a fence as written on the session: one window around the run. */
  async function asWritten(plan: Plan, call: SubjectCall): Promise<Ran & { records: EvidenceRecord[]; ms: number }> {
    session.begin(call.callId, call.script);
    const started = Date.now();
    let ran: Ran;
    try {
      ran = await run(plan);
    } catch (error) {
      ran = { failed: "load-failed", detail: words(error) };
    }
    const ms = Date.now() - started;
    return { ...ran, records: await session.end(), ms };
  }

  // Loaded on the first catalog fence only: parity brings the wirekit hosts with it.
  let parity: Promise<FenceRunner> | undefined;
  /** Runs the tested example a fence includes, through parity's driver for its language, on the session. */
  async function byParity(plan: Plan, call: SubjectCall): Promise<Ran & { records: EvidenceRecord[]; ms: number }> {
    try {
      parity ??= import("../parity/fences.js").then(({ fenceRunner }) => fenceRunner(kit, { session, runtime, scratch: join(deps.scratch, "parity"), goCacheDir: deps.goCacheDir, credential: token }));
      const proved = await (await parity).run(plan.fence.code, plan.include!, call);
      return "failed" in proved ? { ...proved, records: [], ms: 0 } : proved;
    } catch (error) {
      return { failed: "load-failed", detail: words(error), records: [], ms: 0 };
    }
  }

  const spec: SubjectSpec = {
    id: DOCS_ID,
    target: "docs",
    source,
    root: kit,
    findingSubject: "docs",
    blame: "docs",
    capabilities: { pager: "unknown", responseMap: "identity", bodyComplete: true, modes: ["call"] },
    idempotency: "never",
  };
  const notProvable = (reason: NotProvable, detail: string): SubjectResult => ({ kind: "not-provable", reason, detail });
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;

  return {
    spec,
    fences: () => docs.examples.map((row) => row.fence),
    bound: () => new Set([...plans.values()].filter((plan) => !plan.unbound).map((plan) => plan.key)),
    unbound: () => new Map([...plans.values()].filter((plan) => plan.unbound).map((plan) => [plan.key, plan.unbound!])),
    invoke(call: SubjectCall): Promise<SubjectResult> {
      const plan = plans.get(call.operationKey);
      if (!plan) return Promise.resolve(notProvable("no-binding", `the kit's docs have no example at ${call.operationKey}`));
      if (plan.unbound) return Promise.resolve(notProvable(plan.unbound.reason, plan.unbound.detail));
      if (call.mode !== "call") return Promise.resolve(notProvable("unsupported-mode", `a docs example runs as written; it has no ${call.mode} mode`));
      if (closed) return Promise.resolve(notProvable("load-failed", "the docs subject is closed"));
      const work = async (): Promise<SubjectResult> => {
        const { records, ms, ...ran } = plan.runner === "parity" ? await byParity(plan, call) : await asWritten(plan, call);
        if ("failed" in ran) return notProvable(ran.failed, ran.detail);
        if (records.length === 0) {
          const said = ran.outcome.kind === "error" ? `: ${ran.outcome.error.message}` : "";
          return notProvable("no-binding", `the example at ${plan.key} sent no request${said}`);
        }
        return { kind: "ran", outcome: ran.outcome, records, ms };
      };
      const next = queue.then(work, work);
      queue = next.catch(() => undefined);
      return next;
    },
    async close() {
      closed = true;
      await queue;
      if (parity) await (await parity.catch(() => undefined))?.close();
    },
  };
}
