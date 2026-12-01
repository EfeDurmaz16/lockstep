/**
 * `diff --observe` on a ChangeSet (design-pr8 2.6; moved from src/impact.ts observeDiff onto causes). A
 * read-only pass of the check engine's control (observeAgainst: GET and HEAD only) tells which breaking
 * causes a client of the base spec actually trips over:
 *
 * - without --base-url, against the stand-in of the head spec (Lockstep's reference server). The result is
 *   labeled "stand-in", never "observed": it is the spec talking to itself, not the API.
 * - with --base-url, against that host. A removed field or a removed read that the host no longer serves is
 *   "failed" (gone); one it still serves is "passed" (the spec is ahead of the API).
 *
 * A probe result is attached only to the cause whose operation and location it tested. A request-side cause
 * cannot be seen by a read and is "not-probed". Nothing here decides a level.
 */
import type { Contract } from "../contract/types.js";
import { contractOf } from "../contract/doc.js";
import { LOOPBACK_RPS } from "../engine/plan.js";
import { observeAgainst } from "../engine/run.js";
import type { Finding } from "../findings/types.js";
import { toLegacyIr } from "../graph/legacy.js";
import type { ApiGraph } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import { isLoopbackHost } from "../runtime/credentials.js";
import type { RuntimeContext } from "../runtime/context.js";
import { indexGraph } from "../graph/index.js";
import { startReferenceServer } from "../serve.js";
import type { SourceDocument } from "../source/document.js";
import type { Verdict } from "../verdict/types.js";
import type { ChangeSet, WireCause, WireChange } from "./model.js";
import type { ObservedCause } from "./render/sentences.js";

export interface ObserveResult extends ObservedCause {
  cause: string;
  operation: OperationKey;
  outcome: "failed" | "passed" | "not-probed";
  against: "base-url" | "stand-in";
  detail: string;
}

/** What `diff --json --observe` adds to the ChangeSet it prints. */
export interface ObserveSummary {
  against: "base-url" | "stand-in";
  /** Breaking causes a probe saw fail (stand-in) or found gone (base URL). */
  observedFailures: number;
  /** Breaking causes a base URL still serves: the spec is ahead of the API. */
  specAhead: number;
  /** Breaking causes no read can show. */
  notProbed: number;
  /** api.breaking of the set: what the spec diff predicts. */
  predictedBreaking: number;
}

export interface ObservedSide {
  graph: ApiGraph;
  doc: SourceDocument;
}

const OBSERVE_CREDENTIAL = "LOCKSTEP_OBSERVE_TOKEN";

type Probe = { kind: "operation-removed" } | { kind: "response-field"; field: string };

function isBreaking(cause: WireCause): boolean {
  return cause.severity === "high" || cause.severity === "critical";
}

/** What a read can show of one cause: a removed operation, or a response field. Anything else is not probed. */
function probeOf(cause: WireCause, wire: readonly WireChange[]): Probe | undefined {
  const row = wire[cause.rows[0] ?? -1];
  if (!row) return undefined;
  // The native differ spells its rules "lockstep/<family>.<oasdiff twin>"; the twin is what a probe reads.
  const rule = cause.rule.replace(/^lockstep\/[^.]*\./, "");
  if (row.location.in === "operation" && /^api-(path-)?removed/.test(rule)) return { kind: "operation-removed" };
  if (row.location.in === "response" && cause.direction === "response") {
    const field = row.location.path.at(-1);
    if (field) return { kind: "response-field", field };
  }
  return undefined;
}

function contractOfSide(side: ObservedSide): Contract | undefined {
  try {
    return contractOf(side.doc, side.graph, indexGraph(side.graph));
  } catch {
    return undefined;
  }
}

async function pass(contract: Contract, baseUrl: string, token: string | undefined, runtime: RuntimeContext): Promise<Verdict | undefined> {
  if (token !== undefined) runtime.creds.add(OBSERVE_CREDENTIAL, token, { from: "env" });
  try {
    return await observeAgainst(contract, {
      kind: "live",
      baseUrl,
      ...(token !== undefined ? { credential: OBSERVE_CREDENTIAL } : {}),
      ...(isLoopbackHost(new URL(baseUrl).hostname) ? { rps: LOOPBACK_RPS } : {}),
    }, runtime);
  } catch {
    return undefined;
  }
}

/** A failing finding about the field a cause names, on an operation the cause reaches (or a shared schema). */
function namesField(finding: Finding, cause: WireCause, field: string): boolean {
  const pointer = (finding.anchors ?? []).find((anchor) => anchor.startsWith("schema:")) ?? "";
  if (!pointer.includes(`/properties/${field}/`) && !finding.claim.includes(`(body ${field})`)) return false;
  return cause.owner !== undefined || (finding.operationKey !== undefined && cause.operations.includes(finding.operationKey as OperationKey)) || /seen on \d+ operations$/.test(finding.claim);
}

function failing(verdict: Verdict): Finding[] {
  const gating = new Set(verdict.gating);
  return verdict.findings.filter((finding) => gating.has(finding.fingerprint));
}

function brokenBy(verdict: Verdict, cause: WireCause, probe: Probe): boolean {
  const rows = failing(verdict);
  if (probe.kind === "operation-removed") return rows.some((finding) => finding.code === "LS-API-ROUTE-MISSING" && finding.operationKey !== undefined && cause.operations.includes(finding.operationKey as OperationKey));
  return rows.some((finding) => finding.code === "LS-RES-SCHEMA" && namesField(finding, cause, probe.field));
}

function provenOn(verdict: Verdict, cause: WireCause): boolean {
  return verdict.operations.some((row) => row.status === "proven" && cause.operations.includes(row.operation as OperationKey));
}

function row(cause: WireCause, outcome: ObserveResult["outcome"], against: ObserveResult["against"], detail: string): ObserveResult {
  return { cause: cause.id, operation: cause.operations[0] ?? ("" as OperationKey), outcome, against, detail };
}

/**
 * One result per breaking cause. Without `baseUrl` a client of the base spec reads the stand-in of the head
 * spec; with it, the host itself is read (GET and HEAD only).
 */
export async function observeChangeSet(
  set: ChangeSet,
  sides: { base: ObservedSide; head: ObservedSide },
  options: { baseUrl?: string; token?: string },
  runtime: RuntimeContext,
): Promise<ObserveResult[]> {
  const breaking = set.causes.filter(isBreaking);
  if (!breaking.length) return [];
  const probes = new Map(breaking.map((cause) => [cause.id, probeOf(cause, set.wire)]));
  const against: ObserveResult["against"] = options.baseUrl ? "base-url" : "stand-in";
  const notProbed = (cause: WireCause, why: string): ObserveResult => row(cause, "not-probed", against, why);
  const baseContract = contractOfSide(sides.base);
  if (!baseContract) return breaking.map((cause) => notProbed(cause, "the base spec has no contract a read can be judged by"));
  if (options.baseUrl) return observeLive(breaking, probes, sides, baseContract, options.baseUrl, options.token, runtime);

  let server;
  try {
    server = await startReferenceServer(toLegacyIr(sides.head.graph, { doc: sides.head.doc }));
  } catch (error) {
    return breaking.map((cause) => notProbed(cause, `the stand-in of the head spec did not start: ${error instanceof Error ? error.message : String(error)}`));
  }
  try {
    const verdict = await pass(baseContract, server.url, server.token, runtime);
    return breaking.map((cause) => {
      const probe = probes.get(cause.id);
      if (!probe) return notProbed(cause, "a read cannot show a request-side change");
      if (!verdict) return notProbed(cause, "the read pass against the stand-in did not run");
      if (brokenBy(verdict, cause, probe)) return row(cause, "failed", "stand-in", "a client of the base spec failed reading the stand-in of the head spec");
      if (provenOn(verdict, cause)) return row(cause, "passed", "stand-in", "a client of the base spec read the stand-in of the head spec without failing");
      return notProbed(cause, "no read reached the operation");
    });
  } finally {
    await server.close();
  }
}

async function observeLive(
  breaking: readonly WireCause[],
  probes: ReadonlyMap<string, Probe | undefined>,
  sides: { base: ObservedSide; head: ObservedSide },
  baseContract: Contract,
  baseUrl: string,
  token: string | undefined,
  runtime: RuntimeContext,
): Promise<ObserveResult[]> {
  const isRead = (cause: WireCause): boolean => cause.operations.some((key) => key.startsWith("GET "));
  const probed = breaking.filter((cause) => {
    const probe = probes.get(cause.id);
    return probe !== undefined && (probe.kind === "response-field" || isRead(cause));
  });
  const old = probed.length ? await pass(baseContract, baseUrl, token, runtime) : undefined;
  const gone = new Set<string>();
  const present = new Set<string>();
  if (old) {
    for (const cause of probed) {
      if (brokenBy(old, cause, probes.get(cause.id)!)) gone.add(cause.id);
      else if (probes.get(cause.id)!.kind === "operation-removed" && provenOn(old, cause)) present.add(cause.id);
    }
  }
  const fields = probed.filter((cause) => probes.get(cause.id)!.kind === "response-field" && !gone.has(cause.id));
  if (fields.length) {
    const headContract = contractOfSide(sides.head);
    const now = headContract ? await pass(headContract, baseUrl, token, runtime) : undefined;
    for (const cause of fields) {
      const probe = probes.get(cause.id)!;
      if (probe.kind !== "response-field" || !now) continue;
      if (now.findings.some((finding) => (finding.code === "LS-RES-FIELD-UNDECLARED" || finding.code === "LS-RES-SCHEMA") && namesField(finding, cause, probe.field))) present.add(cause.id);
    }
  }
  return breaking.map((cause) => {
    if (gone.has(cause.id)) return row(cause, "failed", "base-url", `gone on ${baseUrl}`);
    if (present.has(cause.id)) return row(cause, "passed", "base-url", `still served by ${baseUrl}: the spec is ahead of the API`);
    if (!probes.get(cause.id)) return row(cause, "not-probed", "base-url", "a read cannot show a request-side change");
    return row(cause, "not-probed", "base-url", old ? "no read reached the operation" : "the read pass did not run");
  });
}

/** The counts `diff --json --observe` prints beside the set. */
export function observeSummary(set: ChangeSet, results: readonly ObserveResult[], against: ObserveResult["against"]): ObserveSummary {
  return {
    against,
    observedFailures: results.filter((result) => result.outcome === "failed").length,
    specAhead: against === "base-url" ? results.filter((result) => result.outcome === "passed").length : 0,
    notProbed: results.filter((result) => result.outcome === "not-probed").length,
    predictedBreaking: set.api.breaking.length,
  };
}
