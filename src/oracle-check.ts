import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asyncClientClassName, clientClassName, generateSurfaces, surfacePlanFromFiles } from "./generate.js";
import { omissionLine } from "./adapter.js";
import { compare, runHttp, runPython, runTs, type Mismatch, type Observation, type Step } from "./harness.js";
import { operationRef, operationsOf, type ApiIR, type Operation } from "./ir.js";
import { redactString } from "./redact.js";
import { getPath } from "./scenario.js";
import { listItemsPath, volatileFieldNames } from "./schema.js";
import { VOLATILE_KEY } from "./normalize.js";
import { startReferenceServer } from "./serve.js";
import { writeGenerated } from "./write.js";

export interface OracleCheckOptions {
  limit?: number;
  files?: Record<string, string>;
  token?: string;
  headers?: Record<string, string>;
}

export interface OracleGap {
  operationId: string;
  status: number;
  reason?: string;
}

export interface OracleVote {
  operationId: string;
  ok: boolean;
  attribution?: "client" | "reference-server";
  cause?: string;
}

export interface OracleClaim {
  title: string;
  ok: boolean;
  detail: string;
}

export interface OracleCheckReport {
  name: string;
  version: string;
  oracleUrl: string;
  operations: number;
  covered: number;
  gaps: OracleGap[];
  votes: OracleVote[];
  specFindings: string[];
  findings: number;
  ok: boolean;
  /** True when no operation was covered: nothing was verified. */
  inconclusive: boolean;
  claims: OracleClaim[];
  lines: string[];
}

/**
 * A discovery candidate. `refComparable` marks a successful response that actually
 * carried a collection, whose body the generated reference server and the oracle can
 * compare (volatile fields and headers aside). A seeded GET-by-id is not refComparable:
 * its id comes from the oracle's own data, which the reference server does not hold, so
 * only the SDK-vs-oracle vote runs.
 */
interface Candidate {
  step: Step;
  op: Operation;
  refComparable: boolean;
  discoveredBy: "param-free" | "seeded-id";
}

/**
 * Every param-free GET in the spec, probed directly. GET only: reads are where an
 * independent oracle is the tie-breaker, and a read never mutates the caller's oracle.
 * The old discovery ran the vote through a capped proposeScenarios(limit) sample and then
 * dropped every GET whose captured $id never resolved statically, so a 390-operation spec
 * probed two operations and covered none. Building candidates straight from the IR is what
 * lets a real emulator's served collections actually get covered.
 */
function paramFreeGets(ir: ApiIR): Candidate[] {
  const out: Candidate[] = [];
  for (const op of operationsOf(ir)) {
    if (op.method !== "get" || op.pathParams.length) continue;
    const ref = operationRef(ir, op);
    out.push({
      step: { name: ref, operationId: ref, args: {} },
      op,
      refComparable: false,
      discoveredBy: "param-free",
    });
  }
  return out;
}

function resourceOf(ir: ApiIR, op: Operation): string | undefined {
  return ir.resources.find((resource) => resource.operations.some((item) => item.id === op.id))?.name;
}

/** First id-like value from a covered collection response, to seed a GET-by-id on that resource. */
function seedFrom(value: unknown, list: Operation, ir: ApiIR): string | number | undefined {
  const itemsPath = list.pagination?.itemsPath ?? listItemsPath(list.success, ir.schemas);
  const rows = itemsPath === "$" ? value : getPath(value, itemsPath);
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row || typeof row !== "object") return undefined;
  const record = row as Record<string, unknown>;
  // first id-like scalar wins; other id fields stay uncovered.
  for (const key of ["id", "name", "slug", "uid", "key"]) {
    const found = record[key];
    if (typeof found === "string" || typeof found === "number") return found;
  }
  return undefined;
}

/** Single-path-param GETs seeded from a covered collection on the same resource. */
function seededGetById(ir: ApiIR, seeds: Map<string, string | number>): Candidate[] {
  const out: Candidate[] = [];
  for (const op of operationsOf(ir)) {
    if (op.method !== "get" || op.pathParams.length !== 1) continue;
    const resource = resourceOf(ir, op);
    const seed = resource ? seeds.get(resource) : undefined;
    const param = op.pathParams[0];
    if (seed === undefined || !param) continue;
    const ref = operationRef(ir, op);
    out.push({
      step: { name: ref, operationId: ref, args: { [param.name]: seed } },
      op,
      refComparable: false,
      discoveredBy: "seeded-id",
    });
  }
  return out;
}

const REFERENCE_LABEL = "generated reference server";

// Fields and headers that differ between two independently stateful servers by nature.
// Stripping them keeps a live emulator's ids, timestamps, and rate-limit headers from
// reading as a generated-reference-server bug, the normalization the design note flagged.
const VOLATILE_FIELDS = ["id", "created_at", "createdAt", "updated_at", "updatedAt"];
const VOLATILE_HEADER = /rate-?limit|^x-request-id$|^x-vercel-id$|^x-vercel-cache$|^date$|^age$/i;

function stripVolatileHeaders(obs: Observation): Observation {
  const headers = obs.response?.headers;
  if (!headers) return obs;
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!VOLATILE_HEADER.test(name)) kept[name] = value;
  }
  return { ...obs, response: { ...obs.response!, headers: kept } };
}

/** Top-level collection length of a read, or undefined for a singular (non-list) read. */
function itemCount(value: unknown, op: Operation, ir: ApiIR): number | undefined {
  const itemsPath = op.pagination?.itemsPath ?? listItemsPath(op.success, ir.schemas);
  const rows = itemsPath === "$" ? value : getPath(value, itemsPath);
  return Array.isArray(rows) ? rows.length : undefined;
}

const NOTHING_VERIFIED =
  "the oracle is reachable but shares no covered operation with the spec, so nothing was verified";
const NO_DISCOVERY_CANDIDATE =
  "the spec has no discoverable param-free GET, so the oracle was not contacted and nothing was verified";

function firstFor(mismatches: Mismatch[], step: string): Mismatch | undefined {
  return mismatches.find((row) => row.step === step);
}

/**
 * Compare generated TypeScript, sync Python, and async Python clients with an
 * independent HTTP oracle on covered GET operations.
 *
 * Phase 1 discovers coverage by probing the oracle directly from the IR: every param-free
 * GET, plus a GET-by-id once a covered collection on the same resource hands back a real id
 * to seed. Only a successful response is covered. Authentication failures, unsupported
 * routes, server failures, GraphQL errors, and transport failures are gaps, out of the
 * vote and unable to produce a false-green agreement.
 *
 * Phase 2 votes only on covered operations. The generated client (SDK) runs against the
 * oracle and must match it byte for byte: that is claim one, and disagreement is a client
 * bug. On param-free collection reads the generated reference server is a third source,
 * compared to the oracle with volatile ids, timestamps, and headers normalized away; a
 * surviving disagreement there is our reference-server bug. A seeded GET-by-id uses the
 * oracle's own id, which the reference server does not hold, so the reference server does
 * not vote on it. The generated server alone can never outvote the oracle.
 *
 * A reachable oracle that shares no covered operation with the spec is inconclusive, not a
 * pass: nothing was verified, so the run fails loudly rather than going vacuously green.
 */
export async function runOracleCheck(
  ir: ApiIR,
  oracleUrl: string,
  options: OracleCheckOptions = {},
): Promise<OracleCheckReport> {
  const limit = options.limit ?? 20;
  if (!Number.isInteger(limit) || limit <= 0) throw new Error("oracle check limit must be a positive integer");
  if (ir.omitted?.length) {
    const detail = `not run; ${ir.omitted.length} declared operation${ir.omitted.length === 1 ? " was" : "s were"} omitted: ${ir.omitted.map(omissionLine).join("; ")}`;
    const claims: OracleClaim[] = [
      { title: "SDK equals the independent oracle", ok: false, detail },
      { title: "generated reference server equals the independent oracle", ok: false, detail },
    ];
    const lines = [
      "LOCKSTEP CHECK --against",
      "",
      "API",
      `${ir.name} ${ir.version}, ${ir.source.operationCount} modeled operations`,
      `Oracle not contacted: ${oracleUrl}`,
      ...ir.omitted.map((row) => `  - ${omissionLine(row)}`),
      "",
      "Claims",
      ...claims.flatMap((claim) => `✗ ${claim.title}\n  ${claim.detail}`.split("\n")),
      "",
      "Result: INCONCLUSIVE",
      "the IR is incomplete, so no oracle vote ran",
      "",
      "That is not a published-client audit. Use audit for that.",
    ];
    return {
      name: ir.name,
      version: ir.version,
      oracleUrl,
      operations: ir.source.operationCount,
      covered: 0,
      gaps: [],
      votes: [],
      specFindings: [],
      findings: 0,
      ok: false,
      inconclusive: true,
      claims,
      lines,
    };
  }
  const token = options.token;
  const headers = options.headers;
  const redactList = token ? [token] : [];
  const generated = options.files ?? generateSurfaces(ir, { sanitizeIds: true }).files;
  const surfacePlan = surfacePlanFromFiles(ir, generated);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-oracle-"));
  writeGenerated(dir, generated);

  // Phase 1: coverage discovery against the independent oracle.
  const roots = paramFreeGets(ir).slice(0, limit);
  const rootObs = await runHttp(ir, roots.map((candidate) => candidate.step), { baseUrl: oracleUrl, token, headers });
  const reached = rootObs.some((row) => row.status !== undefined);
  if (roots.length && !reached) {
    const why = rootObs.find((row) => row.error)?.error ?? "no HTTP response";
    throw new Error(`the oracle at ${oracleUrl} is unreachable: ${why}`);
  }

  const gaps: OracleGap[] = [];
  const covered: { candidate: Candidate; obs: Observation }[] = [];
  const seeds = new Map<string, string | number>();
  const gapReason = (obs: Observation | undefined): string =>
    obs?.error ?? (obs?.status === undefined ? "no HTTP response" : `HTTP ${obs.status}`);

  roots.forEach((candidate, index) => {
    const obs = rootObs[index];
    if (!obs?.ok) {
      gaps.push({ operationId: candidate.step.operationId, status: obs?.status ?? 0, reason: gapReason(obs) });
      return;
    }
    const observedCandidate = { ...candidate, refComparable: itemCount(obs.value, candidate.op, ir) !== undefined };
    covered.push({ candidate: observedCandidate, obs });
    const resource = resourceOf(ir, candidate.op);
    if (observedCandidate.refComparable && resource && !seeds.has(resource)) {
      const seed = seedFrom(obs?.value, candidate.op, ir);
      if (seed !== undefined) seeds.set(resource, seed);
    }
  });

  const byId = seededGetById(ir, seeds).slice(0, Math.max(0, limit - roots.length));
  if (byId.length) {
    const byIdObs = await runHttp(ir, byId.map((c) => c.step), { baseUrl: oracleUrl, token, headers });
    byId.forEach((candidate, index) => {
      const obs = byIdObs[index];
      if (!obs?.ok) {
        gaps.push({ operationId: candidate.step.operationId, status: obs?.status ?? 0, reason: gapReason(obs) });
        return;
      }
      covered.push({ candidate, obs: obs! });
    });
  }

  const coveredSteps = covered.map((row) => row.candidate.step);
  const coveredOracle = covered.map((row) => row.obs);

  // Volatile fields drift between two independently stateful servers. A field is
  // volatile when the spec types it as a date/time (schema) or its name matches a
  // known volatile shape (id, timestamps, counters). The compare keeps its presence
  // and type but waives its value, so a dropped or retyped field still fails.
  const schemaVolatile = new Set<string>();
  for (const { candidate } of covered) volatileFieldNames(candidate.op.success, ir.schemas, undefined, schemaVolatile);
  const isVolatile = (key: string): boolean => VOLATILE_KEY.test(key) || schemaVolatile.has(key);
  const refCovered = covered.filter((row) => row.candidate.refComparable);
  const collectionCount = refCovered.length;
  const seededCount = covered.filter((row) => row.candidate.discoveredBy === "seeded-id").length;
  const singularCount = covered.length - collectionCount - seededCount;

  // Phase 2: the vote on covered operations only.
  const server = await startReferenceServer(ir, 0, { token });
  const votes: OracleVote[] = [];
  const specFindings: string[] = [];
  let clientMismatches: Mismatch[] = [];
  let refMismatches: Mismatch[] = [];
  let refCompared = 0;
  try {
    if (coveredSteps.length) {
      const clientObs: Observation[] = [];
      const generatedTarget = { baseUrl: oracleUrl, token, headers, target: "generated-semantic" as const, surfacePlan };
      const tsObs = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, coveredSteps, generatedTarget);
      clientObs.push(...tsObs.map((row) => ({ ...row, label: "generated TypeScript", clientId: "generated-ts" })));
      const pyObs = await runPython(join(dir, "sdk.py"), clientClassName(ir), ir, coveredSteps, generatedTarget);
      clientObs.push(...pyObs.map((row) => ({ ...row, label: "generated Python", clientId: "generated-py" })));
      const pyAsyncObs = await runPython(join(dir, "sdk.py"), asyncClientClassName(ir), ir, coveredSteps, generatedTarget);
      clientObs.push(...pyAsyncObs.map((row) => ({ ...row, label: "generated Python async", clientId: "generated-py-async" })));

      // Client vs oracle: both hit the oracle, so a faithful SDK matches it exactly.
      // Only volatile field values are waived (their presence and type still checked),
      // so a mangled or dropped field is still caught while a drifting timestamp is not.
      // This compare also carries the spec-vs-oracle findings, reported informational.
      const clientReport = compare(coveredOracle.map(stripVolatileHeaders), clientObs.map(stripVolatileHeaders), ir.schemas, [], isVolatile);
      clientMismatches = clientReport.mismatches.filter((row) => row.label !== "spec");
      for (const row of clientReport.mismatches.filter((m) => m.label === "spec")) {
        specFindings.push(redactString(`${row.step}: ${row.cause}`, redactList));
      }

      // Reference server vs oracle: only param-free collection reads, with volatile fields
      // and headers normalized so a live emulator's ids do not read as a generated bug. The
      // two are independent data stores, so a value compare only means "same data, field by
      // field" when they hold the same number of items; a differently populated collection
      // (the empty-emulator case) is a data difference, not a bug, so the reference server
      // abstains on it rather than false-red. The client-vs-oracle vote still stands there.
      if (refCovered.length) {
        const refSteps = refCovered.map((row) => row.candidate.step);
        const genObs = await runHttp(ir, refSteps, { baseUrl: server.url, token });
        const oracleForRef: Observation[] = [];
        const genForRef: Observation[] = [];
        refCovered.forEach((row, index) => {
          const gen = genObs[index];
          if (!gen) return;
          // Abstain only when auth gated the op on either side (the oracle waives auth, the
          // fixture enforces the spec, or the reverse): there is nothing to compare, and the
          // SDK vote still stands. A 5xx or other error stays in the compare and reds, so a
          // generation defect in the reference server is never swallowed.
          const authGated = (status: number | undefined) => status === 401 || status === 403;
          if (authGated(row.obs.status) || authGated(gen.status)) return;
          const oracleCount = itemCount(row.obs.value, row.candidate.op, ir);
          const refCount = itemCount(gen.value, row.candidate.op, ir);
          if (oracleCount !== undefined && refCount !== undefined && oracleCount !== refCount) return;
          oracleForRef.push(stripVolatileHeaders(row.obs));
          genForRef.push(stripVolatileHeaders({ ...gen, label: REFERENCE_LABEL }));
        });
        refCompared = genForRef.length;
        if (genForRef.length) {
          const refReport = compare(oracleForRef, genForRef, ir.schemas, VOLATILE_FIELDS, isVolatile);
          refMismatches = refReport.mismatches.filter((row) => row.label === REFERENCE_LABEL);
        }
      }

      for (const { candidate } of covered) {
        const client = firstFor(clientMismatches, candidate.step.name);
        const ref = candidate.refComparable ? firstFor(refMismatches, candidate.step.name) : undefined;
        if (client) {
          votes.push({ operationId: candidate.step.operationId, ok: false, attribution: "client", cause: redactString(client.cause, redactList) });
        } else if (ref) {
          votes.push({ operationId: candidate.step.operationId, ok: false, attribution: "reference-server", cause: redactString(ref.cause, redactList) });
        } else {
          votes.push({ operationId: candidate.step.operationId, ok: true });
        }
      }
    }
  } finally {
    await server.close();
  }

  const inconclusive = covered.length === 0;
  const inconclusiveReason = roots.length === 0 ? NO_DISCOVERY_CANDIDATE : NOTHING_VERIFIED;
  // Claims read from the deduplicated votes, not the raw mismatch lists: a divergence the
  // client already owns (attributed client-first) is not also charged to the reference server.
  const clientCauses = votes.filter((v) => v.attribution === "client");
  const refCauses = votes.filter((v) => v.attribution === "reference-server");
  const findings = clientCauses.length + refCauses.length;
  const clientOk = !inconclusive && clientCauses.length === 0;
  const refOk = !inconclusive && refCauses.length === 0;
  const ok = clientOk && refOk;
  const abstained = collectionCount - refCompared;

  const claims: OracleClaim[] = [
    {
      title: "SDK equals the independent oracle",
      ok: clientOk,
      detail: inconclusive
        ? inconclusiveReason
        : clientOk
          ? `${covered.length} covered operation${covered.length === 1 ? "" : "s"}, TypeScript, Python, and async Python matched the oracle`
          : clientCauses.map((v) => `${v.operationId}: ${v.cause}`).join("; "),
    },
    {
      title: "generated reference server equals the independent oracle",
      ok: refOk,
      detail: inconclusive
        ? inconclusiveReason
        : refOk
          ? refCompared
            ? `${refCompared} reference read${refCompared === 1 ? "" : "s"} agreed with the oracle${abstained ? `, ${abstained} abstained on data population` : ""}`
            : collectionCount
              ? `${collectionCount} collection read${collectionCount === 1 ? "" : "s"} abstained: the oracle and reference server hold different data`
              : "no collection reads to compare"
          : refCauses.map((v) => `${v.operationId}: ${v.cause}`).join("; "),
    },
  ];

  const coverageLine = inconclusive
    ? `0 covered (${inconclusiveReason}), ${gaps.length} emulator gap${gaps.length === 1 ? "" : "s"}`
    : `${covered.length} covered (${collectionCount} collection, ${singularCount} singular, ${seededCount} seeded by id), ${gaps.length} emulator gap${gaps.length === 1 ? "" : "s"} (out of the vote, never red)`;

  const lines = [
    "LOCKSTEP CHECK --against",
    "",
    "API",
    `${ir.name} ${ir.version}, ${ir.source.operationCount} operations`,
    `Oracle: ${oracleUrl}`,
    "",
    "Phase 1: coverage",
    coverageLine,
    ...gaps.slice(0, 20).map((gap) => `  - ${gap.operationId}: ${gap.status || "no response"}${gap.reason ? ` (${gap.reason})` : ""}`),
    ...(gaps.length > 20 ? [`  ... ${gaps.length - 20} more gaps`] : []),
    "",
    "Phase 2: three-source vote (client, generated server, oracle; oracle wins ties)",
    ...claims.map((claim) => `${claim.ok ? "✓" : "✗"} ${claim.title}\n  ${claim.detail}`).flatMap((line) => line.split("\n")),
    ...(specFindings.length ? ["", "Spec vs oracle (informational)", ...specFindings.slice(0, 20).map((row) => `  - ${row}`)] : []),
    "",
    `Result: ${inconclusive ? "INCONCLUSIVE" : ok ? "PASS" : "FAIL"}`,
    ...(inconclusive ? [inconclusiveReason] : []),
    "",
    "That is not a published-client audit. Use audit for that.",
  ];

  return {
    name: ir.name,
    version: ir.version,
    oracleUrl,
    operations: ir.source.operationCount,
    covered: covered.length,
    gaps,
    votes,
    specFindings,
    findings,
    ok,
    inconclusive,
    claims,
    lines,
  };
}

export function formatOracleCheck(report: OracleCheckReport): string {
  return `${report.lines.join("\n")}\n`;
}

/**
 * Drive the optional `emulate` peer (github.com/vercel-labs/emulate) for one service so
 * a user who has it installed gets one command. It is a peer, not a hard dependency: 14
 * services is heavy. Absent, this points the user back at --against.
 */
export async function withEmulator<T>(service: string, fn: (url: string) => Promise<T>): Promise<T> {
  const specifier = "emulate";
  // Import and inspect the error: emulate is ESM with an exports map, so a CJS
  // require.resolve check reports it missing even when it is installed.
  let mod: {
    createEmulator?: (opts: { service: string }) => Promise<{ url: string; close?: () => Promise<void> }>;
    default?: { createEmulator?: (opts: { service: string }) => Promise<{ url: string; close?: () => Promise<void> }> };
  };
  try {
    mod = await import(specifier);
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(
        `--emulate needs the optional "emulate" package (github.com/vercel-labs/emulate), which is not installed. ` +
          `Install it as a peer, or run an oracle yourself and pass check --against <url>.`,
      );
    }
    throw error;
  }
  const create = mod.createEmulator ?? mod.default?.createEmulator;
  if (typeof create !== "function") {
    throw new Error(`the installed "emulate" package has no createEmulator export; run your oracle and pass check --against <url>.`);
  }
  const emulator = await create({ service });
  try {
    return await fn(String(emulator.url));
  } finally {
    await emulator.close?.();
  }
}
