import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { typescript } from "./typescript-lazy.js";
import type { ApiIR } from "./ir.js";
import { clientClassName } from "./legacy-emit/plan.js";
import { viewKitFiles } from "./kit/generate.js";
import { legacyApi } from "./graph/legacy.js";
import { startReferenceServer } from "./serve.js";
import { packageRoot } from "./project.js";
import { pythonArgv } from "./python-floor.js";
import { jsonEqual } from "./normalize.js";
import { declaredPythonPackages } from "./package-artifacts.js";
import { strictTypeErrors } from "./typecheck.js";
import { writeGenerated } from "./write.js";
import { cliEnvOfFiles } from "./cli-kit/model.js";
import { kitIdentity } from "./client/identity.js";
import { graphOfView } from "./graph/legacy.js";

export interface DocFence {
  lang: string;
  body: string;
  /** Marked `<!-- setup -->`: runs before every later fence of its language that builds no client of its own. */
  setup?: boolean;
}

export interface DocExampleResult {
  lang: string;
  status: "pass" | "fail" | "unrunnable";
  detail: string;
}

export interface DocsRunReport {
  spec: string;
  ok: boolean;
  runnable: number;
  unrunnable: number;
  failed: number;
  examples: DocExampleResult[];
}

export function parseDocFences(markdown: string): DocFence[] {
  return [...markdown.matchAll(/```([a-zA-Z0-9]+)\n([\s\S]*?)```/g)].map((row) => ({
    lang: (row[1] ?? "").toLowerCase(),
    body: row[2] ?? "",
    ...(/<!--\s*setup\s*-->\s*$/.test(markdown.slice(0, row.index)) ? { setup: true } : {}),
  }));
}

const SHELL_LANGS = new Set(["sh", "shell", "bash", "console", "zsh"]);

/** Spec-authored prose the README quotes. Its fences are the provider's, never executed. */
export const VERBATIM_START = "<!-- verbatim:start -->";
export const VERBATIM_END = "<!-- verbatim:end -->";

function withoutVerbatim(markdown: string): string {
  let out = markdown;
  for (;;) {
    const from = out.indexOf(VERBATIM_START);
    if (from < 0) return out;
    const to = out.indexOf(VERBATIM_END, from);
    out = to < 0 ? out.slice(0, from) : out.slice(0, from) + out.slice(to + VERBATIM_END.length);
  }
}

/** POSIX-ish words: single quotes literal, double quotes and bare words expand $NAME. */
export function shellWords(line: string, env: NodeJS.ProcessEnv): string[] {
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
    } else {
      let end = index;
      while (end < line.length && !/[\s'"]/.test(line[end]!)) end += 1;
      current += expand(line.slice(index, end));
      index = end - 1;
      started = true;
    }
  }
  if (started) words.push(current);
  return words;
}

/** The fence builds its own client, so a setup fence must not be prepended. */
function constructsClient(fence: DocFence, className: string | undefined): boolean {
  if (!className) return false;
  return fence.lang === "python"
    ? new RegExp(`\\b(Async)?${className}\\(`).test(fence.body)
    : new RegExp(`new\\s+${className}\\(`).test(fence.body);
}

function labeledUnrunnable(fence: DocFence): boolean {
  return /(^|\n)\s*(\/\/|#)\s*unrunnable\b/i.test(fence.body);
}

function runnableLang(lang: string): boolean {
  return lang === "ts" || lang === "typescript" || lang === "js" || lang === "javascript" || lang === "python";
}

function langFamily(lang: string): string {
  if (lang === "typescript" || lang === "js" || lang === "javascript") return "ts";
  if (SHELL_LANGS.has(lang)) return "sh";
  return lang;
}

function reportedLang(fence: DocFence): string {
  if (SHELL_LANGS.has(fence.lang)) return "cli";
  return fence.lang === "python" && /(^|\n)\s*(async def\b|asyncio\.run\()/.test(fence.body)
    ? "python-async"
    : fence.lang;
}

/** The JSON fence that documents this example's output. Sibling fences in other
 *  languages may sit between the example and its output (TS, Python, then one
 *  Output block); another fence of the same language ends the search. */
function expectedAfter(fences: DocFence[], index: number, isExample: (fence: DocFence) => boolean): unknown | undefined {
  const family = langFamily(fences[index]?.lang ?? "");
  for (let i = index + 1; i < fences.length; i += 1) {
    const next = fences[i];
    if (!next) break;
    if (next.lang === "json") {
      try {
        return JSON.parse(next.body);
      } catch {
        return undefined;
      }
    }
    if (next.setup || next.lang === "go" || (isExample(next) && langFamily(next.lang) === family)) break;
  }
  return undefined;
}

function runProcess(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 20_000,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`${command} timed out`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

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

function jsonKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function firstJsonDifference(expected: unknown, observed: unknown, path = "$"): string {
  if (jsonEqual(expected, observed)) return path;
  if (Array.isArray(expected) && Array.isArray(observed)) {
    if (expected.length !== observed.length) return `${path}.length`;
    for (let index = 0; index < expected.length; index += 1) {
      if (!jsonEqual(expected[index], observed[index])) return firstJsonDifference(expected[index], observed[index], `${path}[${index}]`);
    }
  }
  if (typeof expected === "object" && expected !== null && !Array.isArray(expected)
    && typeof observed === "object" && observed !== null && !Array.isArray(observed)) {
    const expectedRecord = expected as Record<string, unknown>;
    const observedRecord = observed as Record<string, unknown>;
    for (const key of Object.keys(expectedRecord)) {
      if (!(key in observedRecord)) return `${path}.${key} (missing)`;
      if (!jsonEqual(expectedRecord[key], observedRecord[key])) {
        return firstJsonDifference(expectedRecord[key], observedRecord[key], `${path}.${key}`);
      }
    }
    const extra = Object.keys(observedRecord).find((key) => !(key in expectedRecord));
    if (extra) return `${path}.${extra} (extra)`;
  }
  return `${path}: documented ${jsonKind(expected)}, observed ${jsonKind(observed)}`;
}

async function runTsFence(
  body: string,
  files: Record<string, string>,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<unknown> {
  // The documented import is the kit's own name, so read it from the metadata
  // the kit ships rather than passing it alongside.
  const packageName = (() => {
    try {
      const value = JSON.parse(files["package.json"] ?? "{}") as { name?: unknown };
      return typeof value.name === "string" && value.name ? value.name : "generated-kit";
    } catch {
      return "generated-kit";
    }
  })();
  // package.json first: NodeNext reads `type` to decide whether the example may top level await.
  writeFileSync(join(cwd, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  // A local-path pnpm install links the owned kit into node_modules. Keep the
  // test package outside node_modules so Node follows that same resolution path
  // and resolves the compiled dist artifacts the kit's exports map names.
  const installed = join(cwd, "installed-kit");
  mkdirSync(installed, { recursive: true });
  writeGenerated(installed, files);
  const packageLink = join(cwd, "node_modules", ...packageName.split("/"));
  mkdirSync(dirname(packageLink), { recursive: true });
  symlinkSync(installed, packageLink, "dir");
  writeFileSync(join(cwd, "example.ts"), `${body.trim()}\n`);
  const errors = strictTypeErrors(cwd, ["example.ts"]);
  if (!errors) throw new Error("strict typecheck unavailable: node ambient types did not resolve, so the example was not verified");
  // Errors inside sdk.ts belong to claims 2 and 3. This claim owns the example.
  const first = errors.find((row) => row.file === "example.ts");
  if (first) throw new Error(`example does not typecheck: ${first.file}:${first.line} ${first.message}`);
  const js = typescript().transpileModule(readFileSync(join(cwd, "example.ts"), "utf8"), {
    compilerOptions: { module: typescript().ModuleKind.ESNext, target: typescript().ScriptTarget.ES2022 },
    fileName: "example.ts",
  }).outputText;
  writeFileSync(join(cwd, "example.js"), js);
  const result = await runProcess(process.execPath, [join(cwd, "example.js")], cwd, env);
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || "typescript example failed");
  return lastJson(result.stdout);
}

/** A wheel exposes only what the packaging metadata declares, so stage exactly
 *  that and nothing else. The quickstart then imports through the same surface a
 *  consumer gets from a pip install, without paying for a build per fence. */
function stagePythonKit(files: Record<string, string>, root: string): string {
  const pyproject = files["pyproject.toml"] ?? "";
  const floor = /requires-python = ">=(3\.\d+)"/.exec(pyproject)?.[1];
  if (!floor) throw new Error("pyproject.toml has no readable requires-python floor");
  const { packages, modules } = declaredPythonPackages(pyproject);
  const staged: Record<string, string> = {};
  for (const [name, body] of Object.entries(files)) {
    if (!name.includes("/")) {
      if (name.endsWith(".py") && modules.includes(name.slice(0, -3))) staged[name] = body;
      continue;
    }
    // A package root such as src/<import> installs as <import>: the parent
    // directory is the source root and never reaches site-packages.
    const root = packages.find((pkg) => name.startsWith(`${pkg}/`));
    if (root) staged[name.slice(root.lastIndexOf("/") + 1)] = body;
  }
  writeGenerated(root, staged);
  return floor;
}

async function runPyFence(body: string, root: string, floor: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  // The example runs from inside the staged import root, so sys.path carries the
  // declared modules and nothing the kit keeps outside its packaging metadata.
  const script = join(root, "example.py");
  writeFileSync(script, `${body.trim()}\n`);
  const py = pythonArgv(floor);
  const result = await runProcess(py.command, [...py.args, script], root, env, 60_000);
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || "python example failed");
  return lastJson(result.stdout);
}

function kitBins(files: Record<string, string>): string[] {
  try {
    const value = JSON.parse(files["package.json"] ?? "{}") as { bin?: unknown };
    return value.bin && typeof value.bin === "object" ? Object.keys(value.bin as Record<string, unknown>) : [];
  } catch {
    return [];
  }
}

/** The command a shell fence runs, minus a leading `$ ` prompt. Empty for a comment-only fence. */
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
function shellSetupOnly(fence: DocFence): boolean {
  const lines = fence.body.split("\n").map((line) => line.replace(/^\$\s+/, "").trim()).filter((line) => line && !line.startsWith("#"));
  return lines.every((line) => SHELL_SETUP.test(line));
}

async function runCliFence(command: string, bin: string, root: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const words = shellWords(command, env);
  if (words[0] !== bin) throw new Error(`shell example does not start with ${bin}`);
  const result = await runProcess(process.execPath, [join(root, "bin", `${bin}.mjs`), ...words.slice(1)], root, env);
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `${bin} exited ${result.status}`);
  return lastJson(result.stdout);
}

export async function runDocsExamples(opts: {
  ir: ApiIR;
  spec: string;
  readme: string;
  files: Record<string, string>;
  baseUrl: string;
  token?: string;
  /** Both examples document the same JSON; a mutating example must not see the other's writes. */
  reset?: () => Promise<void> | void;
}): Promise<DocsRunReport> {
  const fences = parseDocFences(withoutVerbatim(opts.readme));
  const examples: DocExampleResult[] = [];
  // The kit's one credential and base URL names: its CLI's table holds them; the identity, when it has no CLI.
  const identity = kitIdentity(graphOfView(opts.ir));
  const kitEnv = cliEnvOfFiles(opts.files) ?? { apiKey: identity.credentialEnv, baseUrl: identity.baseUrlEnv };
  // Only the names the README documents. A generator variable left in the
  // environment would let an example that forgot to pass its key still pass.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("LOCKSTEP_")));
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    [kitEnv.baseUrl]: opts.baseUrl,
    [kitEnv.apiKey]: opts.token ?? "",
  };
  const bins = kitBins(opts.files);
  // The CLI gets exactly the variables the README documents for it, the kit's one credential and base URL
  // names (#93). If the binary ignored them, the README's sentence would be false and this claim would show it.
  const cliEnv: NodeJS.ProcessEnv = {
    ...env,
    ...(bins.length ? { [kitEnv.baseUrl]: opts.baseUrl, [kitEnv.apiKey]: opts.token ?? "" } : {}),
  };
  const className = clientClassName(opts.ir);
  const isCli = (fence: DocFence) => SHELL_LANGS.has(fence.lang) && bins.includes(shellWords(shellCommand(fence.body), {})[0] ?? "");
  const isExample = (fence: DocFence) => !fence.setup && (runnableLang(fence.lang) || isCli(fence));
  const setup = new Map<string, string>();
  // One import root per kit: every Python fence reuses the same staged surface.
  let pythonKit: { root: string; floor: string } | undefined;
  let cliKit: string | undefined;
  try {
    for (const [index, fence] of fences.entries()) {
      const lang = reportedLang(fence);
      if (fence.lang === "json") continue;
      if (SHELL_LANGS.has(fence.lang) && !isCli(fence) && !labeledUnrunnable(fence)) {
        // Install and export lines set the reader up; every other shell fence is an
        // example, and one that does not start with the kit's binary cannot run.
        if (shellSetupOnly(fence)) continue;
        examples.push({ lang, status: "fail", detail: `shell example does not start with ${bins.join(" or ") || "the kit's binary"}` });
        continue;
      }
      if (labeledUnrunnable(fence)) {
        examples.push({ lang, status: "unrunnable", detail: "labeled unrunnable" });
        continue;
      }
      if (fence.setup && runnableLang(fence.lang)) {
        setup.set(langFamily(fence.lang), fence.body);
        continue;
      }
      if (!runnableLang(fence.lang) && !isCli(fence)) {
        examples.push({ lang, status: "fail", detail: "unlabeled example was skipped" });
        continue;
      }
      await opts.reset?.();
      const expected = expectedAfter(fences, index, isExample);
      if (expected === undefined) {
        examples.push({ lang, status: "fail", detail: "unlabeled example has no expected output" });
        continue;
      }
      const prelude = constructsClient(fence, className) ? undefined : setup.get(langFamily(fence.lang));
      const body = prelude ? `${prelude.trimEnd()}\n${fence.body}` : fence.body;
      const cwd = mkdtempSync(join(tmpdir(), "lockstep-docs-"));
      try {
        let got: unknown;
        if (isCli(fence)) {
          cliKit ??= (() => {
            const root = mkdtempSync(join(tmpdir(), "lockstep-clikit-"));
            writeGenerated(root, opts.files);
            return root;
          })();
          got = await runCliFence(shellCommand(fence.body), bins.find((bin) => shellCommand(fence.body).startsWith(bin)) ?? bins[0]!, cliKit, cliEnv);
        } else if (fence.lang === "python") {
          pythonKit ??= (() => {
            const root = mkdtempSync(join(tmpdir(), "lockstep-pykit-"));
            return { root, floor: stagePythonKit(opts.files, root) };
          })();
          got = await runPyFence(body, pythonKit.root, pythonKit.floor, env);
        } else {
          got = await runTsFence(body, opts.files, cwd, env);
        }
        if (jsonEqual(got, expected)) {
          examples.push({ lang, status: "pass", detail: "ok" });
        } else {
          examples.push({
            lang,
            status: "fail",
            detail: `output did not match documented JSON at ${firstJsonDifference(expected, got)}; printed ${JSON.stringify(got).slice(0, 160)}`,
          });
        }
      } catch (error) {
        examples.push({
          lang,
          status: "fail",
          detail: error instanceof Error ? error.message : String(error),
        });
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }
  } finally {
    if (pythonKit) rmSync(pythonKit.root, { recursive: true, force: true });
    if (cliKit) rmSync(cliKit, { recursive: true, force: true });
  }
  const runnable = examples.filter((row) => row.status === "pass").length;
  const unrunnable = examples.filter((row) => row.status === "unrunnable").length;
  const failed = examples.filter((row) => row.status === "fail").length;
  return {
    spec: opts.spec,
    ok: failed === 0 && runnable > 0,
    runnable,
    unrunnable,
    failed,
    examples,
  };
}

export function formatDocsRun(report: DocsRunReport): string {
  return [
    `# ${report.spec} executable docs`,
    "",
    `Runnable ${report.runnable}. Unrunnable ${report.unrunnable}. Failed ${report.failed}. ${report.ok ? "ok" : "fail"}.`,
    "",
    "| Example | Result |",
    "| --- | --- |",
    ...report.examples.map((row) => `| ${row.lang} | ${row.status === "pass" ? "ok" : row.detail} |`),
    "",
  ].join("\n");
}

export async function runDocsSuite(opts?: { root?: string; specs?: { id: string; spec: string }[] }): Promise<{
  ok: boolean;
  reports: DocsRunReport[];
  path: string;
}> {
  const root = opts?.root ?? packageRoot();
  const specs = opts?.specs ?? [
    { id: "harbor", spec: "examples/harbor/openapi.yaml" },
    { id: "polar-slice", spec: "test/fixtures/polar-slice.yaml" },
    { id: "pokeapi-slice", spec: "test/fixtures/pokeapi-slice.yaml" },
  ];
  const reports: DocsRunReport[] = [];
  for (const entry of specs) {
    const specPath = resolve(root, entry.spec);
    const ir = legacyApi(entry.id, { text: readFileSync(specPath, "utf8") });
    const files = viewKitFiles(ir);
    const server = await startReferenceServer(ir);
    try {
      reports.push(
        await runDocsExamples({
          ir,
          spec: entry.id,
          readme: files["README.md"] ?? "",
          files,
          baseUrl: server.url,
          token: server.token,
          reset: server.reset,
        }),
      );
    } finally {
      await server.close();
    }
  }
  const dir = resolve(root, "experiments/docs");
  mkdirSync(dir, { recursive: true });
  const body = [
    "# Executable docs",
    "",
    "Sampled check 4. Generated README examples compile, run against the reference server, and match the documented JSON.",
    "",
    "| Spec | runnable | unrunnable | failed |",
    "| --- | ---: | ---: | ---: |",
    ...reports.map((row) => `| ${row.spec} | ${row.runnable} | ${row.unrunnable} | ${row.failed} |`),
    "",
    ...reports.map((row) => formatDocsRun(row)),
  ].join("\n");
  writeFileSync(join(dir, "REPORT.md"), `${body}\n`);
  writeFileSync(join(dir, "results.json"), `${JSON.stringify({ reports }, null, 2)}\n`);
  return { ok: reports.every((row) => row.ok), reports, path: join(dir, "REPORT.md") };
}

/**
 * Every TSDoc `@example` in a generated sdk.ts, as code a reader would paste: the
 * comment gutter removed and the escaped terminator restored. Used to compile the
 * examples against the SDK they document.
 */
export function tsDocExamples(sdk: string): string[] {
  const out: string[] = [];
  const lines = sdk.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*\* @example\s*$/.test(lines[index]!)) continue;
    const body: string[] = [];
    for (index += 1; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (/^\s*\*\/\s*$/.test(line) || /^\s*\* @/.test(line)) break;
      body.push(line.replace(/^\s*\*( |$)/, ""));
    }
    index -= 1;
    out.push(body.join("\n").replace(/\*\\\//g, "*/"));
  }
  return out;
}

/** A TypeScript module that calls every example against a declared client, for a strict compile. */
export function tsDocExamplesModule(sdk: string, className: string): string {
  const examples = tsDocExamples(sdk);
  const imports = [className, ...(/^export class Upload\b/m.test(sdk) ? ["Upload"] : [])];
  return [
    `import { ${imports.join(", ")} } from "./sdk.ts";`,
    `declare const client: ${className};`,
    ...examples.map((example, index) => `export async function example${index}(): Promise<void> {\n${example}\n}`),
    "",
  ].join("\n");
}
