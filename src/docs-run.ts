import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import ts from "typescript";
import type { ApiIR } from "./ir.js";
import { generateSurfaces } from "./generate.js";
import { parseOpenApi } from "./parse.js";
import { startReferenceServer } from "./serve.js";
import { packageRoot } from "./project.js";
import { pythonArgv } from "./python-floor.js";
import { jsonEqual } from "./normalize.js";
import { declaredPythonPackages } from "./package-artifacts.js";
import { strictTypeErrors } from "./typecheck.js";
import { writeGenerated } from "./write.js";

export interface DocFence {
  lang: string;
  body: string;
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
  }));
}

function generatedExamples(markdown: string): string {
  const start = "<!-- lockstep:examples:start -->";
  const end = "<!-- lockstep:examples:end -->";
  const from = markdown.indexOf(start);
  const to = markdown.indexOf(end, from + start.length);
  return from >= 0 && to > from ? markdown.slice(from + start.length, to) : markdown;
}

function labeledUnrunnable(fence: DocFence): boolean {
  return /(^|\n)\s*(\/\/|#)\s*unrunnable\b/i.test(fence.body);
}

function runnableLang(lang: string): boolean {
  return lang === "ts" || lang === "typescript" || lang === "js" || lang === "javascript" || lang === "python";
}

function reportedLang(fence: DocFence): string {
  return fence.lang === "python" && /(^|\n)\s*(async def\b|asyncio\.run\()/.test(fence.body)
    ? "python-async"
    : fence.lang;
}

function expectedAfter(fences: DocFence[], index: number): unknown | undefined {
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
    if (runnableLang(next.lang) || next.lang === "go") break;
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
  const js = ts.transpileModule(readFileSync(join(cwd, "example.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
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
  const fences = parseDocFences(generatedExamples(opts.readme));
  const examples: DocExampleResult[] = [];
  const env = {
    ...process.env,
    LOCKSTEP_BASE_URL: opts.baseUrl,
    LOCKSTEP_TOKEN: opts.token ?? "",
  };
  // One import root per kit: every Python fence reuses the same staged surface.
  let pythonKit: { root: string; floor: string } | undefined;
  try {
    for (const [index, fence] of fences.entries()) {
      const lang = reportedLang(fence);
      if (fence.lang === "json" || fence.lang === "bash") continue;
      if (labeledUnrunnable(fence)) {
        examples.push({ lang, status: "unrunnable", detail: "labeled unrunnable" });
        continue;
      }
      if (!runnableLang(fence.lang)) {
        examples.push({ lang, status: "fail", detail: "unlabeled example was skipped" });
        continue;
      }
      await opts.reset?.();
      const expected = expectedAfter(fences, index);
      if (expected === undefined) {
        examples.push({ lang, status: "fail", detail: "unlabeled example has no expected output" });
        continue;
      }
      const cwd = mkdtempSync(join(tmpdir(), "lockstep-docs-"));
      try {
        let got: unknown;
        if (fence.lang === "python") {
          pythonKit ??= (() => {
            const root = mkdtempSync(join(tmpdir(), "lockstep-pykit-"));
            return { root, floor: stagePythonKit(opts.files, root) };
          })();
          got = await runPyFence(fence.body, pythonKit.root, pythonKit.floor, env);
        } else {
          got = await runTsFence(fence.body, opts.files, cwd, env);
        }
        if (jsonEqual(got, expected)) {
          examples.push({ lang, status: "pass", detail: "ok" });
        } else {
          examples.push({
            lang,
            status: "fail",
            detail: `output did not match documented JSON at ${firstJsonDifference(expected, got)}`,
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
    const ir = parseOpenApi(entry.id, readFileSync(specPath, "utf8"));
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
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
