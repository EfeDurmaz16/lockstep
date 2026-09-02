import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asyncClientClassName, clientClassName, generateSurfaces, surfacePlanFromFiles } from "./generate.js";
import { omissionLine } from "./adapter.js";
import { compare, runHttp, runPython, runTs, type Mismatch, type Observation, type Step } from "./harness.js";
import { operationRef, operationsOf, type ApiIR, type Operation } from "./ir.js";
import { isSecretKey, redactString } from "./redact.js";
import { getPath } from "./scenario.js";
import { listItemsPath, volatileFieldNames } from "./schema.js";
import { VOLATILE_KEY } from "./normalize.js";
import { startReferenceServer } from "./serve.js";
import { writeGenerated } from "./write.js";
import { assertEmulatorFixtureSession, type EmulatorFixtureEvidence } from "./emulator-driver.js";

export { withEmulator } from "./emulator-driver.js";

export type OracleSource =
  | { kind: "independent-http" }
  | { kind: "emulator-fixture"; service: string; evidence?: EmulatorFixtureEvidence };

export interface OracleCheckOptions {
  limit?: number;
  files?: Record<string, string>;
  token?: string;
  headers?: Record<string, string>;
  source?: OracleSource;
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

export interface OracleAbstention {
  operationId: string;
  reason: "auth-gated" | "item-count-difference";
  targetStatus?: number;
  referenceStatus?: number;
  targetItems?: number;
  referenceItems?: number;
}

export interface OracleClaim {
  title: string;
  verified: boolean;
  ok: boolean;
  detail: string;
}

export interface OracleCheckReport {
  name: string;
  version: string;
  oracleUrl: string;
  source: OracleSource;
  operations: number;
  covered: number;
  gaps: OracleGap[];
  votes: OracleVote[];
  abstentions: OracleAbstention[];
  specFindings: string[];
  findings: number;
  ok: boolean;
  /** True when no finding exists but at least one required claim was not verified. */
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
 * Below this length a value is not distinctive enough to blank out of diagnostics:
 * redacting "1" or "/v1" corrupts every status code and count in the report.
 */
const MIN_REDACTED_LENGTH = 8;

/**
 * Header names whose value is a credential. Narrower than a bare substring match:
 * "sig" alone also matches X-Design-Id, so a plain id would be blanked everywhere.
 */
function credentialHeader(name: string): boolean {
  return isSecretKey(name) || /auth|credential|password|secret|token/i.test(name);
}

function secretVariants(value: string): string[] {
  if (!value) return [];
  const variants = new Set([value]);
  try {
    variants.add(decodeURIComponent(value.replace(/\+/g, "%20")));
  } catch {}
  for (const item of [...variants]) variants.add(encodeURIComponent(item));
  return [...variants].filter(Boolean);
}

function oracleUrlSecrets(raw: string): string[] {
  try {
    const url = new URL(raw);
    const rawQuery = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1).split("#", 1)[0] ?? "" : "";
    const rawFragment = raw.includes("#") ? raw.slice(raw.indexOf("#") + 1) : "";
    const values = [
      url.username,
      url.password,
      ...[...url.searchParams.values()],
      ...rawQuery.split("&").map((pair) => pair.includes("=") ? pair.slice(pair.indexOf("=") + 1) : ""),
      url.hash.slice(1),
      rawFragment,
    ];
    return [...new Set(values.flatMap(secretVariants))];
  } catch {
    return [];
  }
}

function headerSecrets(headers?: Record<string, string>): string[] {
  return Object.entries(headers ?? {})
    .filter(([name]) => credentialHeader(name))
    .flatMap(([, value]) => secretVariants(value));
}

function validateOracleUrl(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("oracle URL must be an absolute HTTP or HTTPS URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("oracle URL must use HTTP or HTTPS");
  }
  if (url.username || url.password) {
    throw new Error("oracle URL must not include userinfo; pass credentials with --token or --header");
  }
}

function displayOracleUrl(raw: string, redactList: string[]): string {
  try {
    const url = new URL(raw);
    if (url.username || url.password) {
      url.username = "redacted";
      url.password = "";
    }
    if (url.pathname !== "/") url.pathname = "/redacted";
    for (const name of new Set(url.searchParams.keys())) url.searchParams.set(name, "redacted");
    url.hash = "";
    return redactString(url.toString(), redactList);
  } catch {
    return redactString(raw, redactList);
  }
}

function axisCauses(
  mismatches: Mismatch[],
  covered: { candidate: Candidate; obs: Observation }[],
  attribution: "client" | "reference-server",
  redactList: string[],
): OracleVote[] {
  const stepToOperation = new Map(covered.map(({ candidate }) => [candidate.step.name, candidate.step.operationId]));
  const grouped = new Map<string, string[]>();
  for (const mismatch of mismatches) {
    const operationId = stepToOperation.get(mismatch.step) ?? mismatch.operationId ?? mismatch.step;
    const causes = grouped.get(operationId) ?? [];
    const cause = redactString(mismatch.cause, redactList);
    if (!causes.includes(cause)) causes.push(cause);
    grouped.set(operationId, causes);
  }
  return [...grouped].map(([operationId, causes]) => ({
    operationId,
    ok: false,
    attribution,
    cause: causes.join(" | "),
  }));
}

function abstentionSummary(abstentions: OracleAbstention[]): string {
  const auth = abstentions.filter((row) => row.reason === "auth-gated").length;
  const count = abstentions.filter((row) => row.reason === "item-count-difference").length;
  return [
    ...(auth ? [`${auth} auth-gated`] : []),
    ...(count ? [`${count} item-count difference${count === 1 ? "" : "s"}`] : []),
  ].join(", ");
}

function sourceWords(source: OracleSource): {
  command: "--against" | "--emulate";
  definite: string;
  short: string;
} {
  return source.kind === "emulator-fixture"
    ? { command: "--emulate", definite: "the emulator fixture", short: "fixture" }
    : { command: "--against", definite: "the independent oracle", short: "oracle" };
}

function sourceLines(source: OracleSource, oracleUrl: string, contacted: boolean): string[] {
  if (source.kind === "independent-http") return [`Oracle${contacted ? "" : " not contacted"}: ${oracleUrl}`];
  if (!source.evidence) return [`Emulator fixture not started: ${source.service}`];
  const evidence = source.evidence;
  return [
    `Emulator fixture${contacted ? "" : " not contacted"}: ${evidence.service} via ${evidence.package}@${evidence.version}`,
    `Fixture evidence: seed config sha256=${evidence.seedConfigSha256}; package.json sha256=${evidence.packageJsonSha256}; dist sha256=${evidence.packageDistSha256}`,
    `Fixture runtime: reset=${String(evidence.reset)}; bind=${evidence.bindAddress}; port=${evidence.portPolicy}`,
  ];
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
  const source = options.source ?? { kind: "independent-http" };
  const words = sourceWords(source);
  const nothingVerified = source.kind === "emulator-fixture"
    ? "the emulator fixture is reachable but shares no covered operation with the spec, so nothing was verified"
    : NOTHING_VERIFIED;
  const noDiscoveryCandidate = source.kind === "emulator-fixture"
    ? "the spec has no discoverable param-free GET, so the emulator fixture was not contacted and nothing was verified"
    : NO_DISCOVERY_CANDIDATE;
  const token = options.token;
  const headers = options.headers;
  if (!Number.isInteger(limit) || limit <= 0) throw new Error("oracle check limit must be a positive integer");
  const omittedFixtureNotStarted = source.kind === "emulator-fixture" && Boolean(ir.omitted?.length) && !source.evidence;
  if (!omittedFixtureNotStarted) validateOracleUrl(oracleUrl);
  const redactList = [...new Set([
    ...secretVariants(token ?? ""),
    ...[...headerSecrets(headers), ...oracleUrlSecrets(oracleUrl)]
      .filter((value) => value.length >= MIN_REDACTED_LENGTH),
  ])].sort((left, right) => right.length - left.length);
  const reportUrl = omittedFixtureNotStarted ? "" : displayOracleUrl(oracleUrl, redactList);
  const safeTargetDiagnostic = (value: string): string => redactString(value.split(oracleUrl).join(reportUrl), redactList);
  const targetCall = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${label} failed: ${safeTargetDiagnostic(message)}`);
    }
  };
  if (source.kind === "emulator-fixture") {
    if (source.evidence) assertEmulatorFixtureSession(oracleUrl, source.service, source.evidence);
    else if (!ir.omitted?.length) throw new Error("emulator fixture checks require evidence from an active Lockstep session");
  }
  if (ir.omitted?.length) {
    const detail = `not run; ${ir.omitted.length} declared operation${ir.omitted.length === 1 ? " was" : "s were"} omitted: ${ir.omitted.map(omissionLine).join("; ")}`;
    const claims: OracleClaim[] = [
      { title: `SDK equals ${words.definite}`, verified: false, ok: false, detail },
      { title: `generated reference server equals ${words.definite}`, verified: false, ok: false, detail },
    ];
    const lines = [
      `LOCKSTEP CHECK ${words.command}`,
      "",
      "API",
      `${ir.name} ${ir.version}, ${ir.source.operationCount} modeled operations`,
      ...sourceLines(source, reportUrl, false),
      ...ir.omitted.map((row) => `  - ${omissionLine(row)}`),
      "",
      "Claims",
      ...claims.flatMap((claim) => `? ${claim.title}\n  ${claim.detail}`.split("\n")),
      "",
      "Result: INCONCLUSIVE",
      "the IR is incomplete, so no oracle vote ran",
      "",
      "That is not a published-client audit. Use audit for that.",
    ];
    return {
      name: ir.name,
      version: ir.version,
      oracleUrl: reportUrl,
      source,
      operations: ir.source.operationCount,
      covered: 0,
      gaps: [],
      votes: [],
      abstentions: [],
      specFindings: [],
      findings: 0,
      ok: false,
      inconclusive: true,
      claims,
      lines,
    };
  }
  const generated = options.files ?? generateSurfaces(ir, { sanitizeIds: true }).files;
  const surfacePlan = surfacePlanFromFiles(ir, generated);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-oracle-"));
  writeGenerated(dir, generated);

  // Phase 1: coverage discovery against the independent oracle.
  const roots = paramFreeGets(ir).slice(0, limit);
  const rootObs = await targetCall("oracle discovery", () =>
    runHttp(ir, roots.map((candidate) => candidate.step), { baseUrl: oracleUrl, token, headers }));
  const reached = rootObs.some((row) => row.status !== undefined);
  if (roots.length && !reached) {
    const why = safeTargetDiagnostic(rootObs.find((row) => row.error)?.error ?? "no HTTP response");
    throw new Error(`${words.definite} at ${reportUrl} is unreachable: ${why}`);
  }

  const gaps: OracleGap[] = [];
  const covered: { candidate: Candidate; obs: Observation }[] = [];
  const seeds = new Map<string, string | number>();
  const gapReason = (obs: Observation | undefined): string => safeTargetDiagnostic(
    obs?.error ?? (obs?.status === undefined ? "no HTTP response" : `HTTP ${obs.status}`),
  );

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
    const byIdObs = await targetCall("oracle seeded discovery", () =>
      runHttp(ir, byId.map((c) => c.step), { baseUrl: oracleUrl, token, headers }));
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
  let server: Awaited<ReturnType<typeof startReferenceServer>> | undefined;
  const votes: OracleVote[] = [];
  const abstentions: OracleAbstention[] = [];
  const specFindings: string[] = [];
  let clientMismatches: Mismatch[] = [];
  let refMismatches: Mismatch[] = [];
  let refCompared = 0;
  try {
    if (coveredSteps.length) {
      const clientObs: Observation[] = [];
      const generatedTarget = { baseUrl: oracleUrl, token, headers, target: "generated-semantic" as const, surfacePlan };
      const tsObs = await targetCall("generated TypeScript oracle vote", () =>
        runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, coveredSteps, generatedTarget));
      clientObs.push(...tsObs.map((row) => ({ ...row, label: "generated TypeScript", clientId: "generated-ts" })));
      const pyObs = await targetCall("generated Python oracle vote", () =>
        runPython(join(dir, "sdk.py"), clientClassName(ir), ir, coveredSteps, generatedTarget));
      clientObs.push(...pyObs.map((row) => ({ ...row, label: "generated Python", clientId: "generated-py" })));
      const pyAsyncObs = await targetCall("generated async Python oracle vote", () =>
        runPython(join(dir, "sdk.py"), asyncClientClassName(ir), ir, coveredSteps, generatedTarget));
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
        server = await startReferenceServer(ir, 0, { token });
        const refSteps = refCovered.map((row) => row.candidate.step);
        const genObs = await runHttp(ir, refSteps, { baseUrl: server.url, token });
        const oracleForRef: Observation[] = [];
        const genForRef: Observation[] = [];
        refCovered.forEach((row, index) => {
          const gen = genObs[index];
          if (!gen) throw new Error(`generated reference server produced no observation for ${row.candidate.step.operationId}`);
          // Abstain only when auth gated the op on either side (the oracle waives auth, the
          // fixture enforces the spec, or the reverse): there is nothing to compare, and the
          // SDK vote still stands. A 5xx or other error stays in the compare and reds, so a
          // generation defect in the reference server is never swallowed.
          const authGated = (status: number | undefined) => status === 401 || status === 403;
          if (authGated(row.obs.status) || authGated(gen.status)) {
            abstentions.push({
              operationId: row.candidate.step.operationId,
              reason: "auth-gated",
              targetStatus: row.obs.status,
              referenceStatus: gen.status,
            });
            return;
          }
          const oracleCount = itemCount(row.obs.value, row.candidate.op, ir);
          const refCount = itemCount(gen.value, row.candidate.op, ir);
          if (oracleCount !== undefined && refCount !== undefined && oracleCount !== refCount) {
            abstentions.push({
              operationId: row.candidate.step.operationId,
              reason: "item-count-difference",
              targetStatus: row.obs.status,
              referenceStatus: gen.status,
              targetItems: oracleCount,
              referenceItems: refCount,
            });
            return;
          }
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
    await server?.close();
  }

  const clientVerified = covered.length > 0;
  const coverageInconclusiveReason = roots.length === 0 ? noDiscoveryCandidate : nothingVerified;
  // Aggregate attribution stays client-first, but independent claims read their own
  // comparison axis. One operation can break both claims and must make both red.
  const clientCauses = axisCauses(clientMismatches, covered, "client", redactList);
  const refCauses = axisCauses(refMismatches, covered, "reference-server", redactList);
  const findings = clientCauses.length + refCauses.length;
  const abstained = abstentions.length;
  const refVerified = refCompared > 0;
  const referenceInconclusiveReason = !clientVerified
    ? coverageInconclusiveReason
    : collectionCount
      ? `${collectionCount} collection read${collectionCount === 1 ? "" : "s"} abstained: ${abstentionSummary(abstentions)}`
      : "no collection reads could compare the generated reference server";
  const clientOk = clientVerified && clientCauses.length === 0;
  const refOk = refVerified && refCauses.length === 0;
  const inconclusive = findings === 0 && (!clientVerified || !refVerified);
  const inconclusiveReason = !clientVerified ? coverageInconclusiveReason : referenceInconclusiveReason;
  const ok = findings === 0 && clientVerified && refVerified;

  const claims: OracleClaim[] = [
    {
      title: `SDK equals ${words.definite}`,
      verified: clientVerified,
      ok: clientOk,
      detail: !clientVerified
        ? coverageInconclusiveReason
        : clientOk
          ? `${covered.length} covered operation${covered.length === 1 ? "" : "s"}, TypeScript, Python, and async Python matched ${words.definite}`
          : clientCauses.map((v) => `${v.operationId}: ${v.cause}`).join("; "),
    },
    {
      title: `generated reference server equals ${words.definite}`,
      verified: refVerified,
      ok: refOk,
      detail: !refVerified
        ? referenceInconclusiveReason
        : refOk
          ? `${refCompared} reference read${refCompared === 1 ? "" : "s"} agreed with ${words.definite}${abstained ? `, ${abstained} abstained (${abstentionSummary(abstentions)})` : ""}`
          : refCauses.map((v) => `${v.operationId}: ${v.cause}`).join("; "),
    },
  ];

  const coverageLine = !clientVerified
    ? `0 covered (${coverageInconclusiveReason}), ${gaps.length} ${words.short} gap${gaps.length === 1 ? "" : "s"}`
    : `${covered.length} covered (${collectionCount} collection, ${singularCount} singular, ${seededCount} seeded by id), ${gaps.length} ${words.short} gap${gaps.length === 1 ? "" : "s"} (out of the vote, never red)`;

  const lines = [
    `LOCKSTEP CHECK ${words.command}`,
    "",
    "API",
    `${ir.name} ${ir.version}, ${ir.source.operationCount} operations`,
    ...sourceLines(source, reportUrl, roots.length > 0),
    "",
    "Phase 1: coverage",
    coverageLine,
    ...gaps.slice(0, 20).map((gap) => `  - ${gap.operationId}: ${gap.status || "no response"}${gap.reason ? ` (${gap.reason})` : ""}`),
    ...(gaps.length > 20 ? [`  ... ${gaps.length - 20} more gaps`] : []),
    "",
    source.kind === "emulator-fixture"
      ? "Phase 2: three-source compatibility check (client, generated server, emulator fixture)"
      : "Phase 2: three-source vote (client, generated server, oracle; oracle wins ties)",
    ...claims.map((claim) => `${!claim.verified ? "?" : claim.ok ? "✓" : "✗"} ${claim.title}\n  ${claim.detail}`).flatMap((line) => line.split("\n")),
    ...(specFindings.length ? ["", `Spec vs ${words.short} (informational)`, ...specFindings.slice(0, 20).map((row) => `  - ${row}`)] : []),
    "",
    `Result: ${inconclusive ? "INCONCLUSIVE" : ok ? "PASS" : "FAIL"}`,
    ...(inconclusive ? [inconclusiveReason] : []),
    "",
    ...(source.kind === "emulator-fixture"
      ? ["An emulator fixture measures generator compatibility, not live vendor truth. Use --against for an independent oracle."]
      : ["That is not a published-client audit. Use audit for that."]),
  ];

  return {
    name: ir.name,
    version: ir.version,
    oracleUrl: reportUrl,
    source,
    operations: ir.source.operationCount,
    covered: covered.length,
    gaps,
    votes,
    abstentions,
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
