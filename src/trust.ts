/**
 * lockstep trust, on the evidence engine (DESIGN 4.12): what an integrator can learn about an
 * API from its spec and a base URL, with no account and no write.
 *
 *   run      `runCheck` with tool "trust": the control reads the API (only GET and HEAD are
 *            admitted, by the policy) and every answer is judged against the raw spec
 *   clients  the clients a project configures (lockstep adapt) run as subjects, like in audit
 *   table    the reviewed SDK mappings: how many operations each published SDK covers. Every
 *            entry of the project's registry is a row, also one that covers nothing
 *
 * The folder holds report.json, REPORT.md and report.html. No token is written to it.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { formatSurfaceLag, loadRegistry, matchingRegistryPackages, surfaceLag, type AdaptPackageEntry, type SurfaceLag } from "./adapt.js";
import { loadReviewedRegistry, projectRegistryFile } from "./adapt/registry.js";
import { clientLines, clientRows, clientSubjects, notComparedLines, type AuditClient, type AuditClientRow, type ClientRun } from "./audit.js";
import { planCheck } from "./engine/plan.js";
import { runCheck } from "./engine/run.js";
import type { CheckOptions } from "./engine/types.js";
import { toLegacyIr } from "./graph/legacy.js";
import type { RuntimeContext } from "./runtime/context.js";
import { CONTROL_ID } from "./subjects/control.js";
import { refusedReason } from "./targets/policy.js";
import { EXCHANGES_FILE, readExchanges } from "./targets/replay.js";
import { buildAccessReport, renderAccessHtml, renderAccessText } from "./verdict/report.js";
import type { Verdict } from "./verdict/types.js";
import { exitCodeOf } from "./verdict/verdict.js";

/** Cases and flows a trust run sends when --limit is not given: a short, polite read of someone else's API. */
export const DEFAULT_GET_LIMIT = 8;

export interface TrustOptions {
  spec: string;
  baseUrl: string;
  cwd: string;
  /** Cases and flows at most. Default DEFAULT_GET_LIMIT. */
  limit?: number;
  /** One registry file to read in place of the project's and the package's. */
  registry?: string;
  projectRoot?: string;
  load?: CheckOptions["load"];
  /** The name the runtime's store holds the API's credential under, when it holds one. */
  credential?: string;
  /** The project's configured clients (lockstep adapt writes them), run beside the control as in audit. */
  clients?: readonly AuditClient[];
  /** Headers a client is constructed with, when its constructor takes them. */
  headers?: Record<string, string>;
}

/** One answer of 401 or 403 the API gave to a read. */
export interface AuthRefusal {
  method: string;
  path: string;
  status: number;
}

export interface TrustRun {
  verdict: Verdict;
  name: string;
  version: string;
  baseUrl: string;
  date: string;
  limit: number;
  /** One row per reviewed SDK mapping. A row that covers 0 operations stays. */
  surfaceLag: SurfaceLag[];
  refused: AuthRefusal[];
  clients: AuditClientRow[];
  notCompared: ClientRun["notCompared"];
  runDir: string;
}

function trustLimit(limit = DEFAULT_GET_LIMIT): number {
  if (!Number.isInteger(limit) || limit < 0) throw new Error("trust --limit must be a non-negative integer");
  return limit;
}

function cannotTrust(options: TrustOptions, runtime: RuntimeContext, reason: string, limit: number): TrustRun {
  const startedAt = runtime.now().toISOString();
  const verdict: Verdict = {
    schema: "lockstep.check/v3", tool: "trust", result: "cannot-judge", ok: false, findings: [], gating: [], quarantined: [], baselined: [], expired: [], operations: [],
    coverage: { operations: 0, proven: 0, partial: 0, failed: 0, notProvable: 0, omitted: 0, provabilityIndex: 0, bySubject: {} },
    budget: { pairsJudged: 0, quarantined: 0, ambiguous: 0, ambiguousShare: 0, perThousandQuarantined: 0, degraded: false },
    run: { schema: "lockstep.run/v1", runId: "", lockstep: runtime.version, startedAt, seed: 0, contract: "" as Verdict["run"]["contract"], subjects: [], target: { kind: "live" }, requests: { sent: 0, refused: 0, byMethod: {} }, files: {} },
    notes: [], cannotJudge: reason,
  };
  return { verdict, name: basename(options.spec), version: "", baseUrl: options.baseUrl, date: startedAt.slice(0, 10), limit, surfaceLag: [], refused: [], clients: [], notCompared: [], runDir: "" };
}

/** Every 401 and 403 the API itself answered, in the order they came. */
function authRefusals(runDir: string): AuthRefusal[] {
  const out: AuthRefusal[] = [];
  for (const file of [join(runDir, EXCHANGES_FILE)]) {
    if (!existsSync(file)) continue;
    for (const record of readExchanges(file)) {
      const status = record.exchange.response?.status;
      if ((status === 401 || status === 403) && refusedReason(record.exchange) === undefined) out.push({ method: record.exchange.request.method.toUpperCase(), path: record.exchange.request.path, status });
    }
  }
  return out;
}

export async function runTrust(options: TrustOptions, runtime: RuntimeContext): Promise<TrustRun> {
  const limit = trustLimit(options.limit);
  const clients = (options.clients ?? []).filter((client) => client.kind === "published");
  const subjects = clientSubjects(clients, options.headers ?? {}, runtime);
  // Read-only by construction: no host is ever allowed a write, so the policy admits GET and HEAD only.
  const check: CheckOptions = {
    spec: options.spec, cwd: options.cwd, tool: "trust", subjects: [CONTROL_ID], baseUrl: options.baseUrl, allowWrites: [], limit,
    ...(options.credential !== undefined ? { credential: options.credential } : {}),
    ...(options.load ? { load: options.load } : {}),
    ...(subjects.extra ? { extra: subjects.extra } : {}),
  };
  const plan = await planCheck(check, runtime);
  if ("cannotJudge" in plan) return cannotTrust(options, runtime, plan.cannotJudge, limit);
  const contract = plan.contract;
  let verdict: Verdict;
  try {
    verdict = await runCheck(plan, check, runtime);
  } finally {
    subjects.cleanup();
  }
  const run = { verdict, ...subjects.report(plan.runDir) };

  const ir = toLegacyIr(contract.graph, { doc: contract.doc });
  // --registry names one file; otherwise the project's reviewed mappings and the package copy, project first.
  const project = !options.registry && options.projectRoot && existsSync(projectRegistryFile(options.projectRoot)) ? loadRegistry(projectRegistryFile(options.projectRoot)) : undefined;
  const registry = options.registry ? loadRegistry(resolve(options.registry)) : loadReviewedRegistry(options.projectRoot);
  const own = new Set(Object.keys(project?.packages ?? {}));
  // A mapping adapt wrote into this project is about this API, so it is a row even when it covers nothing.
  const entries = new Map<string, AdaptPackageEntry>();
  for (const [key, entry] of Object.entries(registry.packages)) if (own.has(key)) entries.set(key, entry);
  for (const entry of matchingRegistryPackages(ir, registry)) entries.set(`${entry.language}:${entry.package}@${entry.version ?? "unversioned"}`, entry);
  return {
    verdict: run.verdict,
    name: ir.name,
    version: ir.version,
    baseUrl: options.baseUrl,
    date: run.verdict.run.startedAt.slice(0, 10),
    limit,
    surfaceLag: [...entries.values()].map((entry) => surfaceLag(ir, entry.mappings, entry.package, entry.language, entry.version)),
    refused: authRefusals(plan.runDir),
    clients: clientRows(clients, run.unloaded),
    notCompared: run.notCompared,
    runDir: plan.runDir,
  };
}

/** For `trust --fail-on-auth`: the line to print when the API refused a read with 401 or 403. */
export function authRefusalFailure(run: Pick<TrustRun, "refused">): string | undefined {
  if (run.refused.length === 0) return undefined;
  const first = run.refused[0]!;
  return `trust --fail-on-auth: the API refused ${run.refused.length} read${run.refused.length === 1 ? "" : "s"} with 401 or 403 (first: ${first.method} ${first.path} answered ${first.status}). Set the token the API expects and run again.`;
}

function lagLines(run: Pick<TrustRun, "surfaceLag">): string[] {
  if (run.surfaceLag.length === 0) return ["No reviewed mapping of a published SDK matches this spec."];
  return run.surfaceLag.map((lag) => formatSurfaceLag(lag).trimEnd().split("\n").slice(0, 2).join(" "));
}

/** What trust prints: the result, what was sent, the findings by code, and the SDK table. */
export function formatTrust(run: TrustRun): string {
  const verdict = run.verdict;
  const requests = verdict.run.requests;
  const methods = Object.entries(requests.byMethod).map(([method, count]) => `${method} ${count}`).join(", ") || "none";
  const result = verdict.result === "cannot-judge" ? `cannot judge: ${verdict.cannotJudge ?? "nothing was compared"}` : verdict.result === "fail" ? `${verdict.gating.length} finding${verdict.gating.length === 1 ? " fails" : "s fail"} the run (the API against its spec${run.clients.length ? ", each client against the API" : ""})` : "the answers that came back match the spec";
  const gating = new Set(verdict.gating);
  const lines = [
    "LOCKSTEP TRUST",
    "",
    `${run.name} ${run.version}`.trim(),
    `base ${run.baseUrl}`,
    `read-only: only GET and HEAD are sent. Sent ${requests.sent} (${methods}); refused before sending ${requests.refused}`,
    `operations proven ${verdict.coverage.proven} of ${verdict.coverage.operations} (limit ${run.limit} cases and flows)`,
    "",
    result,
    "",
  ];
  for (const finding of verdict.findings.slice(0, 12)) lines.push(`  ${gating.has(finding.fingerprint) ? finding.severity : "advisory"} ${finding.code} ${finding.operationKey ?? ""}: ${finding.claim}`);
  if (verdict.findings.length) lines.push("");
  if (run.refused.length) lines.push(`${run.refused.length} read${run.refused.length === 1 ? " was" : "s were"} refused by the API with 401 or 403`, "");
  if (run.clients.length) lines.push("Clients", ...clientLines(run), ...notComparedLines(run), "");
  lines.push("Published SDK coverage of the spec", ...lagLines(run).map((line) => `  ${line}`), "");
  return `${lines.join("\n")}\n`;
}

/** report.json of the trust folder: kernel findings, coverage, and the SDK table. */
export function trustJson(run: TrustRun): Record<string, unknown> {
  const verdict = run.verdict;
  return {
    schema: "lockstep.trust/v2",
    name: run.name,
    version: run.version,
    baseUrl: run.baseUrl,
    date: run.date,
    limit: run.limit,
    result: verdict.result,
    exit: exitCodeOf(verdict),
    ...(verdict.cannotJudge ? { cannotJudge: verdict.cannotJudge } : {}),
    findings: verdict.findings,
    gating: verdict.gating,
    quarantined: verdict.quarantined,
    operations: verdict.operations,
    coverage: verdict.coverage,
    requests: verdict.run.requests,
    refused: run.refused,
    clients: run.clients,
    notCompared: run.notCompared,
    surfaceLag: run.surfaceLag,
    notes: verdict.notes,
  };
}

/** Writes report.json, REPORT.md and report.html. Refuses to write a file that holds a registered secret. */
export function writeTrustFolder(out: string, run: TrustRun, runtime: Pick<RuntimeContext, "creds">): void {
  const access = buildAccessReport(run.verdict, run.runDir, { spec: run.name, title: `Lockstep trust: ${run.name}` });
  const report = [
    "# Trust",
    "",
    "This folder is for the integrator. It does not require an account.",
    "Only GET and HEAD were sent. Tokens are not written here.",
    "",
    "```text",
    formatTrust(run).trimEnd(),
    "```",
    "",
    "## Published SDK coverage, with the operations each SDK does not reach",
    "",
    ...(run.surfaceLag.length ? run.surfaceLag.map((lag) => formatSurfaceLag(lag)) : ["No reviewed mapping of a published SDK matches this spec.", ""]),
    "## Report",
    "",
    "```text",
    renderAccessText(access).trimEnd(),
    "```",
    "",
  ].join("\n");
  const files: Array<[string, string]> = [["report.json", `${JSON.stringify(trustJson(run), null, 2)}\n`], ["REPORT.md", report], ["report.html", renderAccessHtml(access)]];
  const safe = files.map(([name, text]): [string, string] => {
    const clean = runtime.creds.redact(text);
    if (runtime.creds.contains(clean)) throw new Error(`trust refuses to write ${name}: it holds a registered secret that could not be taken out`);
    return [name, clean];
  });
  mkdirSync(out, { recursive: true });
  for (const [name, text] of safe) writeFileSync(join(out, name), text);
}
