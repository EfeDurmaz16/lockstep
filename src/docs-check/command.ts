import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { legacyApi } from "../graph/legacy.js";
import { invocationCwd, resolveProject, resolveUserPath } from "../project.js";
import { indexCommanderCli } from "./cli-source.js";
import { runDocsCheck, type DocsCheckOptions } from "./index.js";
import { indexPythonSdk, type PySdkIndex } from "./py-sdk.js";
import { docsCheckExitCode, formatDocsCheck, reportJson } from "./report.js";
import { resolveTsSdk, type TsSdk } from "./ts-check.js";
import type { OutputFormat } from "./types.js";
import { DOCS_CHECK_HELP } from "./help-text.js";


const VALUE_FLAGS = new Set(["--spec", "--sdk", "--cli", "--cli-source", "--base-url", "--format", "--out", "--max-pages", "--delay-ms", "--host", "--config"]);
const BOOLEAN_FLAGS = new Set(["--execute", "--strict", "--json", "--help", "-h"]);

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/** An input that cannot be read is a usage problem (exit 2), not drift (exit 1). */
function inputOrExit<T>(load: () => T): T {
  try {
    return load();
  } catch (error) {
    fail(`docs-check: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export interface DocsCheckArgs {
  source: string;
  spec?: string;
  sdks: string[];
  cli?: string;
  cliSource?: string;
  execute: boolean;
  baseUrl?: string;
  format: OutputFormat;
  out?: string;
  maxPages?: number;
  delayMs?: number;
  hosts: string[];
  strict: boolean;
  config?: string;
}

export function parseDocsCheckArgs(argv: string[]): DocsCheckArgs {
  const values = new Map<string, string[]>();
  const positionals: string[] = [];
  const booleans = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]!;
    if (VALUE_FLAGS.has(value)) {
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith("--") && !/^--?\d/.test(next))) fail(`${value} requires a value`);
      values.set(value, [...(values.get(value) ?? []), next]);
      i += 1;
      continue;
    }
    if (BOOLEAN_FLAGS.has(value)) {
      booleans.add(value);
      continue;
    }
    if (value.startsWith("--")) fail(`unknown flag ${value} for docs-check. Run lockstep help docs-check.`);
    positionals.push(value);
  }
  const source = positionals[0];
  if (!source) fail(`docs-check needs a docs folder, file, or URL.\n\n${DOCS_CHECK_HELP}`);
  if (positionals.length > 1) fail(`docs-check takes one docs source; got ${positionals.join(", ")}`);
  const format = (booleans.has("--json") ? "json" : (values.get("--format")?.[0] ?? "text")) as OutputFormat;
  if (!["text", "json", "markdown", "github"].includes(format)) fail(`--format must be text, json, markdown, or github`);
  const number = (flag: string): number | undefined => {
    const raw = values.get(flag)?.[0];
    if (raw === undefined) return undefined;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) fail(`${flag} must be a whole number`);
    return parsed;
  };
  const baseUrl = values.get("--base-url")?.[0];
  if (baseUrl && !/^https?:\/\//.test(baseUrl)) fail("--base-url must be an http(s) URL");
  if (baseUrl && booleans.has("--execute")) fail("--execute uses the reference server; --base-url uses a live API. Pick one.");
  const cliSource = values.get("--cli-source")?.[0];
  const cli = values.get("--cli")?.[0];
  if (cliSource && !cli) fail("--cli-source needs --cli <binary name>");
  return {
    source,
    spec: values.get("--spec")?.[0],
    sdks: values.get("--sdk") ?? [],
    cli,
    cliSource,
    execute: booleans.has("--execute"),
    baseUrl,
    format,
    out: values.get("--out")?.[0],
    maxPages: number("--max-pages"),
    delayMs: number("--delay-ms"),
    hosts: values.get("--host") ?? [],
    strict: booleans.has("--strict"),
    config: values.get("--config")?.[0],
  };
}

function looksPython(dir: string): boolean {
  if (statSync(dir).isFile()) return /\.pyi?$/.test(dir);
  if (["__init__.py", "pyproject.toml", "setup.py", "setup.cfg"].some((file) => existsSync(join(dir, file)))) return !existsSync(join(dir, "package.json"));
  return readdirSync(dir).some((file) => file.endsWith(".py"));
}

export function loadSdks(paths: string[], cwd: string, invoked: string): { ts: TsSdk[]; py: PySdkIndex[] } {
  const ts: TsSdk[] = [];
  const py: PySdkIndex[] = [];
  for (const raw of paths) {
    const forced = /^(ts|js|typescript|py|python):(.+)$/.exec(raw);
    const path = resolveUserPath(forced ? forced[2]! : raw, cwd, invoked);
    if (!existsSync(path)) fail(`--sdk ${raw}: ${path} not found`);
    const python = forced ? /^py/.test(forced[1]!) : looksPython(path);
    if (python) py.push(indexPythonSdk(path));
    else ts.push(resolveTsSdk(path));
  }
  return { ts, py };
}

async function loadSpec(spec: string, cwd: string, invoked: string): Promise<{ path: string; text: string }> {
  if (/^https?:\/\//.test(spec)) {
    const response = await fetch(spec, { headers: { "user-agent": "lockstep-docs-check/0.2" } });
    if (!response.ok) fail(`--spec ${spec}: HTTP ${response.status}`);
    return { path: spec, text: await response.text() };
  }
  const path = resolveUserPath(spec, cwd, invoked);
  if (!existsSync(path)) fail(`--spec ${spec}: ${path} not found`);
  return { path, text: readFileSync(path, "utf8") };
}

/** `lockstep docs-check`: parse flags, load the spec and SDKs, run, print, exit 0, 1 or 2. */
export async function docsCheckCommand(argv: string[]): Promise<void> {
  const args = parseDocsCheckArgs(argv);
  const cwd = process.cwd();
  const invoked = invocationCwd();
  const project = resolveProject(cwd, invoked, args.config);
  const specRef = args.spec ?? project?.spec;
  let spec: DocsCheckOptions["spec"];
  if (specRef) {
    const loaded = await loadSpec(specRef, cwd, invoked);
    spec = { path: loaded.path, ir: inputOrExit(() => legacyApi(loaded.path, { text: loaded.text, overlay: project?.overlay })), text: loaded.text };
  }
  const sdks = inputOrExit(() => loadSdks(args.sdks, cwd, invoked));
  if (!spec && !sdks.ts.length && !sdks.py.length && !args.cliSource) fail("docs-check needs something to check against: --spec, --sdk, or --cli-source (or api.spec in lockstep.yaml).");
  if ((args.execute || args.baseUrl) && !spec) fail("--execute and --base-url need --spec");
  const source = /^https?:\/\//.test(args.source) ? args.source : resolveUserPath(args.source, cwd, invoked);
  if (!/^https?:\/\//.test(source) && !existsSync(source)) fail(`${args.source} not found`);
  const report = await runDocsCheck({
    source,
    spec,
    tsSdks: sdks.ts,
    pySdks: sdks.py,
    cli: args.cli ? { name: args.cli, index: args.cliSource ? inputOrExit(() => indexCommanderCli(resolveUserPath(args.cliSource!, cwd, invoked), args.cli!)) : undefined } : undefined,
    execute: args.execute,
    baseUrl: args.baseUrl,
    token: args.baseUrl ? process.env.LOCKSTEP_TOKEN : undefined,
    hosts: args.hosts,
    crawl: { ...(args.maxPages !== undefined ? { maxPages: args.maxPages } : {}), ...(args.delayMs !== undefined ? { delayMs: args.delayMs } : {}) },
  });
  if (args.out) {
    const out = resolve(invoked, args.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(reportJson(report), null, 2)}\n`);
  }
  process.stdout.write(formatDocsCheck(report, args.format, { workspace: process.env.GITHUB_WORKSPACE || invoked }));
  const code = docsCheckExitCode(report, args.strict);
  if (code === 2 && args.strict && report.unmatchedHost) process.stderr.write(`docs-check: most requests call ${report.unmatchedHost.host}, which no spec server names. Rerun with --host ${report.unmatchedHost.host} if it is this API.\n`);
  else if (code === 2 && args.format !== "json") process.stderr.write("docs-check: nothing could be checked. See the skipped reasons above.\n");
  process.exit(code);
}
