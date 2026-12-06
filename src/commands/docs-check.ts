// `lockstep docs-check` on the PR 9 docs engine (design section 3.9, migration step M4). The command keeps its
// name, its v1 flags and its exit codes 0, 1, 2; new behavior is behind new flags. Every network read and child
// process goes through the runtime context; the --base-url token is the LOCKSTEP_TOKEN credential of the
// runtime credential store, never read from process.env here.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DOCS_CHECK_HELP } from "../docs/help-text.js";
import { checkDocsWithModel, DocsInputError, type CheckDocsOptions } from "../docs/index.js";
import { docsExitCode, docsReportJson, formatDocs, type OutputFormat } from "../docs/report.js";
import { applyEdits, planEdits, toPatch } from "../docs/write.js";
import { invocationCwd, resolveProject, resolveUserPath } from "../project.js";
import type { CommandContext } from "./registry.js";

const VALUE_FLAGS = new Set([
  "--spec", "--sdk", "--cli", "--cli-source", "--base-url", "--format", "--out", "--max-pages", "--delay-ms", "--reuse-pages", "--host", "--config",
  "--set", "--baseline", "--site-out", "--patch",
]);
const BOOLEAN_FLAGS = new Set(["--execute", "--strict", "--json", "--help", "-h", "--run", "--no-agent-docs", "--write"]);

/** A usage problem: printed, exit 2. */
class UsageError extends Error {}

export interface DocsCheckArgs {
  source: string;
  spec: string[];
  sdks: string[];
  cli?: string;
  cliSource?: string;
  execute: boolean;
  baseUrl?: string;
  run: boolean;
  set: Record<string, string>;
  format: OutputFormat;
  out?: string;
  maxPages?: number;
  delayMs?: number;
  /** --reuse-pages MINUTES: pages stored by an earlier run less than this long ago are used with no request. */
  reusePages?: number;
  hosts: string[];
  strict: boolean;
  config?: string;
  baseline?: string;
  siteOut?: string;
  agentDocs: boolean;
  write: boolean;
  patch?: string;
}

/** Parses argv. Throws on an unknown flag, a missing value or a bad combination, before anything is read. */
export function parseDocsCheckArgs(argv: readonly string[]): DocsCheckArgs {
  const values = new Map<string, string[]>();
  const positionals: string[] = [];
  const booleans = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]!;
    if (VALUE_FLAGS.has(value)) {
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith("--") && !/^--?\d/.test(next))) throw new UsageError(`${value} requires a value`);
      values.set(value, [...(values.get(value) ?? []), next]);
      i += 1;
      continue;
    }
    if (BOOLEAN_FLAGS.has(value)) {
      booleans.add(value);
      continue;
    }
    if (value.startsWith("--")) throw new UsageError(`unknown flag ${value} for docs-check. Run lockstep help docs-check.`);
    positionals.push(value);
  }
  const source = positionals[0];
  if (!source) throw new UsageError(`docs-check needs a docs folder, file, or URL.\n\n${DOCS_CHECK_HELP}`);
  if (positionals.length > 1) throw new UsageError(`docs-check takes one docs source; got ${positionals.join(", ")}`);
  const format = (booleans.has("--json") ? "json" : (values.get("--format")?.[0] ?? "text")) as OutputFormat;
  if (!["text", "json", "markdown", "github"].includes(format)) throw new UsageError("--format must be text, json, markdown, or github");
  const number = (flag: string): number | undefined => {
    const raw = values.get(flag)?.[0];
    if (raw === undefined) return undefined;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) throw new UsageError(`${flag} must be a whole number`);
    return parsed;
  };
  const maxPages = number("--max-pages");
  const delayMs = number("--delay-ms");
  const reusePages = number("--reuse-pages");
  const baseUrl = values.get("--base-url")?.[0];
  if (baseUrl && !/^https?:\/\//.test(baseUrl)) throw new UsageError("--base-url must be an http(s) URL");
  if (baseUrl && booleans.has("--execute")) throw new UsageError("--execute uses the stand-in API; --base-url uses a live API. Pick one.");
  const cliSource = values.get("--cli-source")?.[0];
  const cli = values.get("--cli")?.[0];
  if (cliSource && !cli) throw new UsageError("--cli-source needs --cli <binary name>");
  if (booleans.has("--write") && values.has("--patch")) throw new UsageError("--write applies the fixes; --patch writes them as a diff. Pick one.");
  const set: Record<string, string> = {};
  for (const pair of values.get("--set") ?? []) {
    const at = pair.indexOf("=");
    if (at <= 0) throw new UsageError(`--set ${pair}: expected name=value`);
    Object.defineProperty(set, pair.slice(0, at), { value: pair.slice(at + 1), enumerable: true, writable: true, configurable: true });
  }
  const one = (flag: string): string | undefined => values.get(flag)?.[0];
  return {
    source,
    spec: values.get("--spec") ?? [],
    sdks: values.get("--sdk") ?? [],
    ...(cli !== undefined ? { cli } : {}),
    ...(cliSource !== undefined ? { cliSource } : {}),
    execute: booleans.has("--execute"),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    run: booleans.has("--run"),
    set,
    format,
    ...(one("--out") !== undefined ? { out: one("--out")! } : {}),
    ...(maxPages !== undefined ? { maxPages } : {}),
    ...(delayMs !== undefined ? { delayMs } : {}),
    ...(reusePages !== undefined ? { reusePages } : {}),
    hosts: values.get("--host") ?? [],
    strict: booleans.has("--strict"),
    ...(one("--config") !== undefined ? { config: one("--config")! } : {}),
    ...(one("--baseline") !== undefined ? { baseline: one("--baseline")! } : {}),
    ...(one("--site-out") !== undefined ? { siteOut: one("--site-out")! } : {}),
    agentDocs: !booleans.has("--no-agent-docs"),
    write: booleans.has("--write"),
    ...(one("--patch") !== undefined ? { patch: one("--patch")! } : {}),
  };
}

const URL_SOURCE = /^https?:\/\//i;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `lockstep docs-check`: parse flags, run checkDocs, print, return 0, 1 or 2. */
export async function run({ argv, runtime, stdout, stderr }: CommandContext): Promise<number> {
  let args: DocsCheckArgs;
  try {
    args = parseDocsCheckArgs(argv);
  } catch (error) {
    stderr.write(`${message(error)}\n`);
    return 2;
  }
  const cwd = runtime.cwd;
  const init = runtime.env.get("INIT_CWD");
  const invoked = invocationCwd(init ? { INIT_CWD: init } : {}, cwd);
  const path = (file: string) => (URL_SOURCE.test(file) ? file : resolveUserPath(file, cwd, invoked));
  try {
    const project = resolveProject(cwd, invoked, args.config);
    const specs = args.spec.length ? args.spec : project?.spec ? [project.spec] : [];
    const source = path(args.source);
    if (!specs.length && !args.sdks.length && !args.cliSource && !URL_SOURCE.test(source)) {
      throw new UsageError("docs-check needs something to check against: --spec, --sdk, or --cli-source (or api.spec in lockstep.yaml).");
    }
    const options: CheckDocsOptions = {
      source,
      spec: specs.map(path),
      sdks: args.sdks.map((raw) => {
        const prefixed = /^([a-z]+):(.+)$/i.exec(raw);
        return prefixed && !/^[A-Za-z]:[\\/]/.test(raw) ? `${prefixed[1]}:${path(prefixed[2]!)}` : path(raw);
      }),
      ...(args.cli ? { cli: { name: args.cli, ...(args.cliSource ? { source: path(args.cliSource) } : {}) } } : {}),
      hosts: args.hosts,
      mode: args.baseUrl ? { live: args.baseUrl } : args.execute ? "execute" : "static",
      run: args.run,
      budget: { ...(args.maxPages !== undefined ? { maxPages: args.maxPages } : {}), ...(args.delayMs !== undefined ? { minIntervalMs: args.delayMs } : {}), ...(args.reusePages ? { reuseFreshMs: args.reusePages * 60_000 } : {}) },
      set: args.set,
      ...(args.baseline ? { baseline: path(args.baseline) } : {}),
      agentDocs: args.agentDocs,
      ...(args.siteOut ? { siteOut: resolve(invoked, args.siteOut) } : {}),
    };
    const { report, model } = await checkDocsWithModel(options, runtime);
    if (args.out) {
      const out = resolve(invoked, args.out);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, docsReportJson(report));
    }
    if (args.write || args.patch !== undefined) {
      if (URL_SOURCE.test(source)) throw new UsageError("--write and --patch need a local docs folder or file");
      const plan = planEdits(report.findings, model, source);
      if (args.write) {
        const written = applyEdits(plan, source);
        stderr.write(`docs-check: ${plan.edits.length} edits applied to ${written.length} files; ${plan.skipped.length} findings left for a person\n`);
      } else {
        const out = resolve(invoked, args.patch!);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, toPatch(plan, source));
      }
    }
    stdout.write(formatDocs(report, args.format, { workspace: runtime.env.get("GITHUB_WORKSPACE") || invoked }));
    const code = docsExitCode(report, args.strict);
    if (code === 2 && args.strict && report.unmatchedHost) stderr.write(`docs-check: most requests call ${report.unmatchedHost.host}, which is not a known API host. Rerun with --host ${report.unmatchedHost.host} if it is this API.\n`);
    else if (code === 2 && args.format !== "json") stderr.write("docs-check: nothing could be checked. See the skipped reasons above.\n");
    return code;
  } catch (error) {
    if (error instanceof UsageError || error instanceof DocsInputError || (error instanceof Error && /^config not found/.test(error.message))) {
      stderr.write(`docs-check: ${message(error)}\n`);
      return 2;
    }
    throw error;
  }
}
