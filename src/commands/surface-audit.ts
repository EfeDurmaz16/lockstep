// `lockstep audit-surface (cli|mcp)=<path | github:org/repo | command | https url>`: the audit of a hand-built
// CLI or MCP server (design PR 9 sections 3.9 and 4.7). A path or github:org/repo is read as source; an https
// URL is a hosted MCP server; anything else is a command line, started only with --blackbox (decision D6).
// Exit 0: audited, no finding of severity high or medium. 1: such a finding. 2: not audited, the reason printed.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { Contract } from "../contract/types.js";
import { EXIT } from "../exit-policy.js";
import type { Finding } from "../findings/types.js";
import type { ApiGraph } from "../graph/types.js";
import type { ReadResult } from "../read/index.js";
import { referenceFromConsensus, referenceFromDocs, referenceFromSpec, type ReferenceModel } from "../read/reference.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { LineageFacts } from "../triangulate/claims.js";
import type { BlackboxSpec, SurfaceAuditReport } from "../surface-audit/types.js";
import { AUDIT_SURFACE_FLAGS } from "./index.js";
import type { CommandContext } from "./registry.js";

const VALUE_FLAGS = new Set<string>(AUDIT_SURFACE_FLAGS.filter((flag) => flag.kind === "value").map((flag) => flag.name));
const BOOLEAN_FLAGS = new Set<string>(AUDIT_SURFACE_FLAGS.filter((flag) => flag.kind === "boolean").map((flag) => flag.name));

export const AUDIT_SURFACE_USAGE =
  "lockstep audit-surface (cli|mcp)=<path | github:org/repo | command | https url> [--spec <file>]... | [--docs <url|dir>] [--sdk <path|github:org/repo>]... [--blackbox] [--base-url-env NAME] [--credential-env NAME] [--token-env NAME] [--probe] [--json] [--out <file>] [--baseline <file>]";

export interface SurfaceArgs {
  kind: "cli" | "mcp";
  target: string;
  specs: string[];
  docs?: string;
  sdks: string[];
  blackbox: boolean;
  baseUrlEnv?: string;
  credentialEnv?: string;
  /** The token bootstrap read from --token-env or --token-stdin, in memory only. */
  token?: string;
  probe: boolean;
  deadline?: string;
  json: boolean;
  out?: string;
  baseline?: string;
}

/** argv to SurfaceArgs; repeated --spec and --sdk collect. */
export function parseSurfaceArgs(argv: readonly string[]): SurfaceArgs | { error: string } {
  const specs: string[] = [];
  const sdks: string[] = [];
  const values: Record<string, string> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index]!;
    if (VALUE_FLAGS.has(word)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) return { error: `${word} requires a value` };
      index += 1;
      if (word === "--spec") specs.push(value);
      else if (word === "--sdk") sdks.push(value);
      else values[word] = value;
      continue;
    }
    if (word.startsWith("--")) {
      if (BOOLEAN_FLAGS.has(word)) continue;
      return { error: `unknown flag ${word}` };
    }
    positionals.push(word);
  }
  if (positionals.length !== 1) return { error: positionals.length ? `one surface at a time, got ${positionals.length}` : "a surface is required: cli=<...> or mcp=<...>" };
  const match = /^(cli|mcp)=(.+)$/s.exec(positionals[0]!);
  if (!match) return { error: `${positionals[0]}: write the surface as cli=<path|command> or mcp=<path|command|https url>` };
  if (specs.length && values["--docs"]) return { error: "--spec and --docs are two references; give one of them" };
  return {
    kind: match[1] as "cli" | "mcp",
    target: match[2]!,
    specs,
    ...(values["--docs"] ? { docs: values["--docs"] } : {}),
    sdks,
    blackbox: argv.includes("--blackbox"),
    ...(values["--base-url-env"] ? { baseUrlEnv: values["--base-url-env"] } : {}),
    ...(values["--credential-env"] ? { credentialEnv: values["--credential-env"] } : {}),
    ...(values["--token"] ? { token: values["--token"] } : {}),
    probe: argv.includes("--probe"),
    ...(values["--deadline"] ? { deadline: values["--deadline"] } : {}),
    json: argv.includes("--json"),
    ...(values["--out"] ? { out: values["--out"] } : {}),
    ...(values["--baseline"] ? { baseline: values["--baseline"] } : {}),
  };
}

export interface SurfaceCommandResult {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
  report?: SurfaceAuditReport;
  suppressed?: number;
}

function usageError(message: string): SurfaceCommandResult {
  return { exitCode: EXIT.cannotJudge, stdout: "", stderr: `lockstep audit-surface: ${message}\nUsage: ${AUDIT_SURFACE_USAGE}\n` };
}

const SERIOUS = new Set<Finding["severity"]>(["critical", "high", "medium"]);

/** The report as text: what was audited, coverage, findings, facts. */
export function formatSurfaceText(report: SurfaceAuditReport, suppressed = 0): string {
  const { inventory, coverage } = report;
  const lines: string[] = [];
  const mode = [inventory.mode.static ? "static" : "", inventory.mode.blackbox !== "none" ? `black box ${inventory.mode.blackbox}` : ""].filter(Boolean).join(", ") || "nothing read";
  lines.push(`${inventory.surface} (${mode}): ${coverage.entries} ${inventory.kind === "mcp" ? "tool(s)" : "command(s)"}, ${coverage.linked} linked to a request, ${coverage.localOnly} local-only, ${coverage.unlinked} not linked`);
  if (coverage.referenceOperations) lines.push(`reference: ${coverage.operationsWithEntry} of ${coverage.referenceOperations} operations reached by an entry`);
  if (inventory.bundledSpec) lines.push(`bundled spec: ${inventory.bundledSpec.file} (${inventory.bundledSpec.operations} operations)`);
  for (const host of inventory.defaultHosts) lines.push(`default host: ${host.url} (${host.at.file}:${host.at.line}${host.envOverride ? `, overridden by ${host.envOverride}` : ""})`);
  lines.push(report.audited ? "audited" : `not audited: ${report.notAudited?.detail} (${report.notAudited?.code})`);
  if (report.findings.length) {
    lines.push("", `Findings (${report.findings.length}):`);
    for (const finding of report.findings) lines.push(`  [${finding.severity}] ${finding.code} blame ${finding.blame}: ${finding.claim}`);
  }
  if (report.facts.length) {
    lines.push("", `Facts (${report.facts.length}):`);
    for (const fact of report.facts) lines.push(`  ${fact.code}: ${fact.claim}`);
  }
  if (suppressed) lines.push("", `${suppressed} finding(s) suppressed by the baseline`);
  for (const note of inventory.model.notes) lines.push(`note: ${note}`);
  return `${lines.join("\n")}\n`;
}

/** The token's own variable: the allowed name whose value is the token bootstrap read (--token-env NAME). */
function tokenEnvName(runtime: RuntimeContext, token: string | undefined): string | undefined {
  if (!token) return undefined;
  return runtime.env.names().find((name) => runtime.env.get(name) === token);
}

interface Reference {
  reference?: ReferenceModel;
  graphs?: ApiGraph[];
  contract?: Contract;
  lineage: LineageFacts;
}

async function referenceOf(args: SurfaceArgs, siblings: readonly ReadResult[]): Promise<Reference> {
  if (args.specs.length) {
    const [{ openApi }, { specView }] = await Promise.all([import("../graph/lower.js"), import("../read/spec-view.js")]);
    const opened = args.specs.map((file) => ({ file, ...openApi(resolve(file)) }));
    let view = specView(opened.map((item) => ({ graph: item.graph, doc: item.doc, file: item.file })));
    // TODO(core change request, PR 3: Swagger 2 host and basePath into servers): delete this block once PR 3 lowers them.
    // PR 3 does not lower a Swagger 2 basePath into a server, so the view has no base path and every request of a
    // client that prefixes it ("/api/v1/sites") would miss its operation. Read it here until the graph carries it.
    const swagger = opened.map((item) => item.doc.root).filter((root) => typeof root.swagger === "string");
    const bases = swagger.map((root) => root.basePath).filter((base): base is string => typeof base === "string" && base !== "/");
    const host = swagger.map((root) => root.host).find((value): value is string => typeof value === "string");
    if (!view.basePaths.length && bases.length) view = { ...view, basePaths: [...new Set(bases)] };
    if (!view.baseUrl && host) view = { ...view, baseUrl: `https://${host}${bases[0] ?? ""}` };
    let contract: Contract | undefined;
    if (args.blackbox && args.baseUrlEnv && args.specs.length === 1) contract = (await import("../contract/doc.js")).openContract(resolve(args.specs[0]!));
    return { reference: referenceFromSpec(view), graphs: opened.map((item) => item.graph), ...(contract ? { contract } : {}), lineage: { built: {}, spec: { digest: opened[0]!.doc.digest } } };
  }
  if (args.docs) {
    const { extractDocs } = await import("../routes/docs.js");
    return { reference: referenceFromDocs(await extractDocs(args.docs)), lineage: { built: {} } };
  }
  const { withoutVersionedTwins } = await import("../surface-audit/index.js");
  const judged = siblings.map((read) => read.model).filter((model) => !model.abstain).map(withoutVersionedTwins);
  if (judged.length) return { reference: referenceFromConsensus(judged, Math.min(2, judged.length)), lineage: { built: {} } };
  return { lineage: { built: {} } };
}

function labelOf(target: string): string {
  const repo = /^github:[^/]+\/([^#@]+)/.exec(target);
  if (repo) return repo[1]!;
  if (/^https:\/\//.test(target)) return new URL(target).host;
  const first = target.trim().split(/\s+/)[0]!;
  return basename(first).replace(/\.(mjs|cjs|js)$/, "") || first;
}

/** Parse, read, audit. Never throws for a source that cannot be resolved: that is exit 2. */
export async function runAuditSurface(args: SurfaceArgs, runtime: RuntimeContext): Promise<SurfaceCommandResult> {
  const deadline = args.deadline === undefined ? undefined : Number(args.deadline);
  if (deadline !== undefined && (!Number.isFinite(deadline) || deadline <= 0)) return usageError(`--deadline ${args.deadline}: expected a positive number of seconds`);
  const hosted = /^https:\/\//.test(args.target);
  if (hosted && args.kind !== "mcp") return usageError("an https URL is a hosted MCP server: write mcp=<url>");
  if (/^http:\/\//.test(args.target)) return usageError("a hosted MCP server is reached over https only");
  const { readSource } = await import("../routes/command.js");
  const { SourceError, resolveSource } = await import("../routes/source.js");
  const { auditSurface } = await import("../surface-audit/index.js");
  const cleanups: Array<() => void> = [];
  try {
    // Sibling SDKs are read first, as SDKs; the surface's calls on them get their requests.
    const siblingReads = await Promise.all(args.sdks.map(async (sdk) => (await readSource(sdk, { kind: "sdk", runtime })).read));
    const reference = await referenceOf(args, siblingReads);
    let root: string | undefined;
    let blackbox: BlackboxSpec | undefined;
    const local = !hosted && existsSync(resolve(runtime.cwd, args.target.trim().split(/\s+/)[0]!));
    const isFile = local && statSync(resolve(runtime.cwd, args.target.trim().split(/\s+/)[0]!)).isFile();
    const tokenEnv = args.credentialEnv ?? tokenEnvName(runtime, args.token);
    if (hosted) {
      let credential: string | undefined;
      if (args.blackbox && args.token) {
        credential = "LOCKSTEP_SURFACE_TOKEN";
        runtime.creds.add(credential, args.token, { from: "env", origins: [new URL(args.target).origin] });
      }
      blackbox = { kind: "mcp-http", url: args.target, ...(credential ? { credential } : {}) };
    } else if (/^github:/.test(args.target) || (local && !(isFile && args.blackbox))) {
      const resolved = await resolveSource(args.target, { runtime });
      cleanups.push(resolved.cleanup);
      root = existsSync(resolved.root) && statSync(resolved.root).isFile() ? dirname(resolved.root) : resolved.root;
    } else if (args.blackbox) {
      blackbox =
        args.kind === "mcp"
          ? { kind: "mcp-stdio", command: args.target, args: [], ...(args.baseUrlEnv ? { baseUrlEnv: args.baseUrlEnv } : {}), ...(tokenEnv ? { credentialEnv: tokenEnv } : {}) }
          : { kind: "cli", bin: args.target, ...(args.baseUrlEnv ? { baseUrlEnv: args.baseUrlEnv } : {}), ...(tokenEnv ? { credentialEnv: tokenEnv } : {}) };
    } else {
      return usageError(`${args.target}: no such file or folder; a command line is started only with --blackbox`);
    }
    const report = await auditSurface(
      {
        kind: args.kind,
        label: labelOf(args.target),
        ...(root ? { root } : {}),
        ...(blackbox ? { blackbox } : {}),
        ...(reference.reference ? { reference: reference.reference } : {}),
        ...(reference.graphs ? { graphs: reference.graphs } : {}),
        ...(reference.contract ? { contract: reference.contract } : {}),
        ...(siblingReads.length ? { siblings: siblingReads.map((read) => read.model), siblingReads } : {}),
        lineage: reference.lineage,
        probe: args.probe,
        ...(deadline !== undefined ? { deadlineMs: Math.round(deadline * 1000) } : {}),
      },
      runtime,
    );
    let suppressed = 0;
    if (args.baseline) {
      const { applyBaseline, loadBaseline } = await import("../suppress/baseline.js");
      const applied = applyBaseline(report.findings, loadBaseline(resolve(runtime.cwd, args.baseline)), runtime.now().toISOString().slice(0, 10));
      suppressed = applied.suppressed.length;
      report.findings = applied.active;
    }
    const json = `${JSON.stringify(report, null, 2)}\n`;
    let stderr = "";
    if (args.out) {
      const target = resolve(runtime.cwd, args.out);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, json);
      stderr += `wrote ${args.out}\n`;
    }
    const stdout = args.json ? json : formatSurfaceText(report, suppressed);
    if (!report.audited) {
      stderr += `lockstep audit-surface: ${report.inventory.surface} was not audited: ${report.notAudited?.detail} (${report.notAudited?.code})\n`;
      return { exitCode: EXIT.cannotJudge, stdout, stderr, report, suppressed };
    }
    const serious = report.findings.some((finding) => SERIOUS.has(finding.severity));
    return { exitCode: serious ? EXIT.finding : EXIT.ok, stdout, stderr, report, suppressed };
  } catch (error) {
    const message = runtime.creds.redact(error instanceof Error ? error.message : String(error));
    if (error instanceof SourceError || (error as NodeJS.ErrnoException)?.code === "ENOENT") return { exitCode: EXIT.cannotJudge, stdout: "", stderr: `lockstep audit-surface: ${message}\n` };
    throw error;
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
}

export async function run({ argv, runtime }: CommandContext): Promise<number> {
  const parsed = parseSurfaceArgs(argv);
  const result = "error" in parsed ? usageError(parsed.error) : await runAuditSurface(parsed, runtime);
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  return result.exitCode;
}
