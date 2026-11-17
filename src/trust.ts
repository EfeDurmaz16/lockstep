import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { operationForRef, operationRef, type ApiIR, type Operation } from "./ir.js";
import { compare, runHttp, type Step } from "./harness.js";
import { buyerImpact, type Severity } from "./severity.js";
import {
  formatSurfaceLag,
  lagLabel,
  loadRegistry,
  matchingRegistryPackages,
  surfaceLag,
  type SurfaceLag,
} from "./adapt.js";
import { loadReviewedRegistry } from "./adapt/registry.js";
import { redactValue, secretsFrom } from "./redact.js";
import { omissionLine } from "./adapter.js";
import { splitWaivedOmissions } from "./overlay.js";
import { judgeTrust, type ExitCode } from "./exit-policy.js";

export interface TrustProbe {
  operationId: string;
  method: string;
  path: string;
  status?: number;
  /** Fetch followed a redirect; the status belongs to the final URL, not the operation. */
  redirected?: boolean;
  ok: boolean;
}

export interface SpecWireFinding {
  kind: "spec-wire";
  step: string;
  cause: string;
  severity: Severity;
}

export interface AuthClass {
  rule: string;
  operationIds: string[];
}

export interface AuthClassFinding {
  kind: "auth-class";
  step: string;
  cause: string;
  severity: Severity;
  class: AuthClass;
  conforming: TrustProbe[];
  outlier: TrustProbe;
}

export type TrustFinding = SpecWireFinding | AuthClassFinding;

export type AuthClassAssessmentState = "uniform" | "drift" | "ambiguous" | "insufficient" | "unsupported";

export interface AuthClassAssessment {
  class: AuthClass;
  state: AuthClassAssessmentState;
  accepted: string[];
  refused: string[];
  nonVoting: string[];
  reason?: string;
}

export interface TrustCoverage {
  probeable: number;
  probed: number;
  skipped: number;
  limit: number;
}

export interface TrustReport {
  name: string;
  version: string;
  baseUrl: string;
  date: string;
  coverage: TrustCoverage;
  probed: TrustProbe[];
  authClasses: AuthClassAssessment[];
  findings: TrustFinding[];
  surfaceLag: SurfaceLag[];
  /** Omissions the overlay waived so trust could run at all. */
  waivedOmissions?: string[];
  verdict: string;
  lines: string[];
}

export const DEFAULT_GET_LIMIT = 8;
const MIN_AUTH_CLASS_SIZE = 4;

function isProbe(op: Operation): boolean {
  return /health|ready|livez|readyz/i.test(`${op.id} ${op.path}`);
}

function trustLimit(limit = DEFAULT_GET_LIMIT): number {
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error("trust --limit must be a non-negative integer");
  }
  return limit;
}

function suppliedByAmbientToken(ir: ApiIR, location: "query" | "header" | "cookie", name: string): boolean {
  const auth = ir.authScheme;
  return auth?.kind === "apiKey" && auth.in === location && auth.name?.toLowerCase() === name.toLowerCase();
}

function hasUnfilledRequiredInput(ir: ApiIR, op: Operation): boolean {
  return [
    ...op.queryParams.map((param) => ({ param, location: "query" as const })),
    ...op.headerParams.map((param) => ({ param, location: "header" as const })),
    ...op.cookieParams.map((param) => ({ param, location: "cookie" as const })),
  ].some(({ param, location }) => param.required && !suppliedByAmbientToken(ir, location, param.name));
}

export function trustGetCandidates(ir: ApiIR): Step[] {
  return ir.resources
    .flatMap((resource) => resource.operations)
    .filter((op) => op.method === "get" && !op.destructive && !op.stream)
    // Auto-probing invents no identifiers or required inputs. This is the set a
    // stranger can run from the spec plus an optional token, so it is the honest
    // denominator for coverage.
    .filter((op) => op.pathParams.length === 0)
    .filter((op) => !hasUnfilledRequiredInput(ir, op))
    .sort((a, b) => {
      const probe = Number(isProbe(b)) - Number(isProbe(a));
      if (probe) return probe;
      return a.pathParams.length - b.pathParams.length;
    })
    .map((op) => {
      const args: Record<string, unknown> = {};
      for (const param of op.pathParams) args[param.name] = "1";
      const query: Record<string, string | number | boolean | undefined> = {};
      if (op.pagination?.limitParam || op.queryParams.some((param) => param.name === "limit")) {
        query[op.pagination?.limitParam ?? "limit"] = 2;
      }
      const ref = operationRef(ir, op);
      return {
        name: ref,
        operationId: ref,
        args,
        query: Object.keys(query).length ? query : undefined,
      };
    });
}

const CREDENTIAL = String.raw`(?:(?:management|admin|service|api|access|bearer|secret|client)\s+)?(?:keys?|tokens?|credentials?)`;
const AUTHORIZATION_QUALIFIER = String.raw`(?:[a-z0-9:_-]+\s+)?(?:roles?|scopes?|permissions?)`;
const ACCESS_VERB = String.raw`(?:access|call|read|write|view|manage|administer|fetch|retrieve|create|update|modify|delete|remove|list|invoke|execute|use|authenticate|authorize)`;
const TARGET_NOUN = String.raw`(?:endpoint|operation|request|call|route|method|resource|api)s?`;
// A requirement clause ends after "required" or points at the operation. "Keys
// required by the workspace" and "tokens required for this prompt" describe
// the resource; "key required to access this endpoint" is auth.
const REQUIREMENT_TAIL = String.raw`(?:$|(?=\s*[,;:)])|\s+(?:to\s+${ACCESS_VERB}\b|(?:for|on)\s+(?:(?:this|all|every|each|any|the)\s+)?${TARGET_NOUN}\b))`;
const AUTH_REQUIREMENTS = [
  new RegExp(String.raw`\b(?:${CREDENTIAL}|authentication|authorization|${AUTHORIZATION_QUALIFIER})\s+(?:is\s+|are\s+)?required${REQUIREMENT_TAIL}`, "i"),
  // "requires a token to be redeemed" spends the resource; it does not demand one.
  new RegExp(String.raw`\brequires?\s+(?:an?\s+|the\s+)?(?:${CREDENTIAL}|authentication|authorization|${AUTHORIZATION_QUALIFIER})\b(?!\s+to\s+be\b)`, "i"),
  /\bmust\s+(?:authenticate|authorize)\b/i,
  new RegExp(String.raw`\bmust\s+(?:provide|use)\s+(?:an?\s+|the\s+|your\s+)?${CREDENTIAL}\b`, "i"),
  new RegExp(String.raw`\bonly\s+(?:${CREDENTIAL}\s+(?:(?:can|may|must)\s+${ACCESS_VERB}\b|are\s+(?:accepted|allowed|supported|authorized)\b|have\s+access\b)|authenticated(?:\s+(?:callers?|users?|clients?))?|authorized(?:\s+(?:callers?|users?|clients?))?)\b`, "i"),
];

function authClauses(op: Operation): string[] {
  const visible = (op.description ?? "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_]/g, "");
  const clauses = visible.match(/[^.!?\n]+[.!?]?/g) ?? [];
  return [...new Set(clauses
    .map((clause) => clause.normalize("NFKC").toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim())
    .filter((clause) => AUTH_REQUIREMENTS.some((requirement) => requirement.test(clause))))]
    .sort();
}

function securityRule(ir: ApiIR, op: Operation): string {
  const requirements = op.authRequirements ?? ir.authRequirements;
  if (requirements !== undefined) {
    if (requirements.length === 0) return "public";
    return requirements
      .map((requirement) => requirement.schemes.length
        ? [...requirement.schemes]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((scheme) => {
            const scopes = [...scheme.scopes].sort();
            return `${scheme.name}${scopes.length ? `[${scopes.join(",")}]` : ""}`;
          })
          .join(" and ")
        : "public")
      .sort()
      .join(" or ");
  }
  const auth = ir.authScheme ?? { kind: ir.auth };
  return [auth.kind, auth.in, auth.name, auth.scheme].filter(Boolean).join(":");
}

function authClassRule(ir: ApiIR, op: Operation): string {
  const clauses = authClauses(op);
  return [securityRule(ir, op), ...clauses].join("; ");
}

/**
 * The probe carries one token. The harness shapes it into the transport named
 * by the first alternative that requires a scheme, exactly as the generated
 * client does, so that alternative is the only one the vote can rest on. One
 * declared scheme is satisfiable; an AND of schemes may want distinct secrets
 * per scheme, which one token cannot supply, so the class abstains instead of
 * reading a uniform refusal as evidence about the operation.
 */
function canProbeAuthClass(ir: ApiIR, op: Operation): boolean {
  const requirements = op.authRequirements ?? ir.authRequirements;
  if (requirements === undefined || requirements.length === 0) return true;
  const alternative = requirements.find((candidate) => candidate.schemes.length);
  if (!alternative) return true;
  if (alternative.schemes.length !== 1) return false;
  const declared = ir.authSchemes?.[alternative.schemes[0]!.name];
  return declared !== undefined && declared.kind !== "none";
}

function authOutcome(probe: TrustProbe): "accepted" | "refused" | undefined {
  // A followed redirect's final status belongs to the page the server sent us
  // to, often a login screen, not to the operation. It is evidence that the
  // credential was not accepted in place, but it cannot vote as acceptance.
  if (probe.redirected) return undefined;
  if (probe.status !== undefined && probe.status >= 200 && probe.status < 300) return "accepted";
  if (probe.status === 401 || probe.status === 403) return "refused";
  return undefined;
}

/**
 * Four members are the minimum: three matching peers establish repeatable live
 * behaviour before one dissent is called an outlier. We report singleton drift
 * only; a split class is ambiguity, not evidence of which operation is wrong.
 * A lone 2xx among auth refusals is critical because it can expose privileged or
 * believable false data. A lone refusal among 2xx responses is high because it
 * loudly blocks a usable operation without returning accepted false data.
 * A declared-public class is anchored to its declaration instead of the
 * minority rule: a 2xx conforms whatever its peers did, and every 401/403 is
 * drift because the spec promised no credential is needed.
 */
function analyzeAuthClasses(
  probed: TrustProbe[],
  ir: ApiIR,
): { findings: AuthClassFinding[]; assessments: AuthClassAssessment[] } {
  const groups = new Map<string, Array<{ probe: TrustProbe; supported: boolean }>>();
  for (const probe of probed) {
    const op = operationForRef(ir, probe.operationId);
    const rule = authClassRule(ir, op);
    const rows = groups.get(rule) ?? [];
    rows.push({ probe, supported: canProbeAuthClass(ir, op) });
    groups.set(rule, rows);
  }

  const findings: AuthClassFinding[] = [];
  const assessments: AuthClassAssessment[] = [];
  for (const [rule, votes] of groups) {
    const rows = votes.map(({ probe }) => probe);
    const declaredClass = { rule, operationIds: rows.map((row) => row.operationId) };
    const unsupported = votes.filter(({ supported }) => !supported).map(({ probe }) => probe.operationId);
    const accepted = votes.filter(({ probe, supported }) => supported && authOutcome(probe) === "accepted").map(({ probe }) => probe);
    const refused = votes.filter(({ probe, supported }) => supported && authOutcome(probe) === "refused").map(({ probe }) => probe);
    const nonVoting = votes
      .filter(({ probe, supported }) => supported && !authOutcome(probe))
      .map(({ probe }) => probe.operationId);
    const evidence = {
      class: declaredClass,
      accepted: accepted.map((row) => row.operationId),
      refused: refused.map((row) => row.operationId),
      nonVoting,
    };
    if (unsupported.length) {
      assessments.push({
        ...evidence,
        state: "unsupported",
        nonVoting: [...nonVoting, ...unsupported],
        reason: "the ambient token transport cannot satisfy this declared security requirement",
      });
      continue;
    }
    if (accepted.length + refused.length < MIN_AUTH_CLASS_SIZE) {
      assessments.push({
        ...evidence,
        state: "insufficient",
        reason: `fewer than ${MIN_AUTH_CLASS_SIZE} operations returned 2xx or 401/403`,
      });
      continue;
    }
    if (rule === "public") {
      if (!refused.length) {
        assessments.push({ ...evidence, state: "uniform" });
        continue;
      }
      assessments.push({ ...evidence, state: "drift" });
      for (const probe of refused) {
        findings.push({
          kind: "auth-class",
          step: probe.operationId,
          cause: `auth class "public": ${probe.method} ${probe.path} returned ${probe.status} while the spec declares no auth requirement`,
          severity: "high",
          class: declaredClass,
          conforming: accepted,
          outlier: probe,
        });
      }
      continue;
    }
    const outlier = accepted.length === 1 && refused.length >= MIN_AUTH_CLASS_SIZE - 1
      ? accepted[0]
      : refused.length === 1 && accepted.length >= MIN_AUTH_CLASS_SIZE - 1
        ? refused[0]
        : undefined;
    if (!outlier) {
      assessments.push({
        ...evidence,
        state: accepted.length === 0 || refused.length === 0 ? "uniform" : "ambiguous",
        ...(accepted.length && refused.length ? { reason: "both outcomes have more than one operation" } : {}),
      });
      continue;
    }
    const conforming = outlier === accepted[0] && accepted.length === 1 ? refused : accepted;
    const acceptedOutlier = authOutcome(outlier) === "accepted";
    assessments.push({ ...evidence, state: "drift" });
    findings.push({
      kind: "auth-class",
      step: outlier.operationId,
      cause: acceptedOutlier
        ? `auth class "${rule}": ${outlier.method} ${outlier.path} returned ${outlier.status} while ${conforming.length} peers returned 401/403`
        : `auth class "${rule}": ${outlier.method} ${outlier.path} returned ${outlier.status} while ${conforming.length} peers returned 2xx`,
      severity: acceptedOutlier ? "critical" : "high",
      class: declaredClass,
      conforming,
      outlier,
    });
  }
  return { findings, assessments };
}

export function authClassDrift(probed: TrustProbe[], ir: ApiIR): AuthClassFinding[] {
  return analyzeAuthClasses(probed, ir).findings;
}

function failedGetLabel(item: TrustProbe): string {
  const status = item.status;
  if (status === 402) return "402 payment required";
  if (status === 401 || status === 403) return `${status} auth`;
  if (status === 404) return "404 missing";
  if (status !== undefined) return String(status);
  return "failed";
}

function failedGetReason(failed: TrustProbe[]): string {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const item of failed) {
    const label = failedGetLabel(item);
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels.join(", ");
}

function coverageSentence(coverage: TrustCoverage): string {
  if (coverage.probeable === 0) return "The spec exposed no automatically probeable GET operations.";
  if (coverage.skipped === 0) return `All ${coverage.probeable} probeable GET operations were probed.`;
  return `${coverage.skipped} of ${coverage.probeable} probeable GET operations were not probed.`;
}

function authClassStateCounts(authClasses: AuthClassAssessment[]): Record<AuthClassAssessmentState, number> {
  return authClasses.reduce<Record<AuthClassAssessmentState, number>>((counts, assessment) => {
    counts[assessment.state] += 1;
    return counts;
  }, { uniform: 0, drift: 0, ambiguous: 0, insufficient: 0, unsupported: 0 });
}

function authClassSummary(authClasses: AuthClassAssessment[]): string {
  const counts = authClassStateCounts(authClasses);
  return `Auth classes: ${authClasses.length} assessed, ${counts.uniform} uniform, ${counts.drift} drift, ${counts.ambiguous} ambiguous, ${counts.insufficient} insufficient, ${counts.unsupported} unsupported.`;
}

function withEvidenceSummary(message: string, report: Pick<TrustReport, "coverage" | "authClasses">): string {
  return `${message} ${coverageSentence(report.coverage)} ${authClassSummary(report.authClasses)}`;
}

export function trustVerdict(report: Pick<TrustReport, "findings" | "surfaceLag" | "probed" | "coverage" | "authClasses">): string {
  const blocking = report.findings.filter((item) => item.severity !== "informational");
  const lag = report.surfaceLag.filter((item) => item.mapping !== "unavailable" && item.uncovered.length);
  const failed = report.probed.filter((item) => !item.ok);
  if (report.coverage.probed === 0) {
    return withEvidenceSummary("No live GET evidence ran. Do not treat this report as a verified claim.", report);
  }
  if (blocking.length) {
    return withEvidenceSummary(
      `Live GET evidence disagrees with the spec on ${blocking.length} point${blocking.length === 1 ? "" : "s"}. Do not treat the spec as a complete claim.`,
      report,
    );
  }
  if (failed.length && !report.findings.length) {
    return withEvidenceSummary(
      `Live GET failed on ${failed.length} path${failed.length === 1 ? "" : "s"} (${failedGetReason(failed)}). Spec-vs-wire ran on the responses that returned.`,
      report,
    );
  }
  if (lag.length) {
    return withEvidenceSummary(`Required fields held on the GETs we ran. Published client coverage lags the spec.`, report);
  }
  if (!report.surfaceLag.length) {
    return withEvidenceSummary(`Required fields held on the GETs we ran. No published SDK in the registry for this API.`, report);
  }
  return withEvidenceSummary(
    `Required fields held on the GETs we ran. Known published clients cover the spec operations we could map.`,
    report,
  );
}

/** GET probes the API refused with 401 or 403: paths whose response shape was
 * never checked because the credential was missing, wrong, expired, or short of access. */
export function authRefusals(report: Pick<TrustReport, "probed">): TrustProbe[] {
  return report.probed.filter((item) => item.status === 401 || item.status === 403);
}

/** The line `--fail-on-auth` prints when it fails the run, or undefined. */
export function authRefusalFailure(report: Pick<TrustReport, "probed">): string | undefined {
  const refused = authRefusals(report);
  if (!refused.length) return undefined;
  const paths = [...new Set(refused.map((item) => `${item.status} ${item.path}`))].slice(0, 5).join(", ");
  return `trust: ${refused.length} of ${report.probed.length} GET probes were refused (401/403): ${paths}. The token is missing, wrong, expired, or lacks access, so those responses were not checked. Check the LOCKSTEP_TOKEN secret.`;
}

/**
 * 0 when live GETs answered and agreed, 1 on a blocking finding, 2 when there was no
 * live evidence to judge: no probeable GET, nothing probed, no HTTP response, or no
 * 2xx response (every probe a 404 or a 401). The rule lives in exit-policy.ts.
 * With `failOnAuth` (#86), any GET refused with 401 or 403 is a failure, exit 1.
 */
export function trustExitCode(report: Pick<TrustReport, "findings" | "coverage" | "probed">, options: { failOnAuth?: boolean } = {}): ExitCode {
  if (options.failOnAuth && authRefusals(report).length) return 1;
  return judgeTrust(report).exit;
}

export async function runTrust(
  ir: ApiIR,
  options: { baseUrl: string; token?: string; limit?: number; registry?: string; waiveOmissions?: string[]; now?: () => Date; projectRoot?: string },
): Promise<TrustReport> {
  const { waived, refused } = splitWaivedOmissions(ir.omitted, options.waiveOmissions);
  if (refused.length) {
    throw new Error([
      "trust refuses an incomplete IR:",
      ...refused.map((row) => `- ${omissionLine(row)}`),
    ].join("\n"));
  }
  const limit = trustLimit(options.limit);
  const candidates = trustGetCandidates(ir);
  const steps = candidates.slice(0, limit);
  const http = steps.length
    ? await runHttp(ir, steps, { baseUrl: options.baseUrl, token: options.token })
    : [];
  const report = compare(http, [], ir.schemas);
  const schemaFindings: SpecWireFinding[] = report.mismatches
    .filter((item) => item.label === "spec")
    .map((item) => ({ kind: "spec-wire", step: item.step, cause: item.cause, severity: item.severity }));
  const probed: TrustProbe[] = http.map((row, index) => {
    const ref = steps[index]?.operationId;
    const op = ref ? operationForRef(ir, ref) : undefined;
    return {
      operationId: steps[index]?.operationId ?? row.step,
      method: "GET",
      path: op?.path ?? row.request?.url ?? row.step,
      // A text 404 page is still a 404: keep the status the harness could not decode.
      status: row.status ?? row.unreadStatus,
      ...(row.redirected ? { redirected: true } : {}),
      ok: row.ok,
    };
  });
  const authAnalysis = analyzeAuthClasses(probed, ir);
  const findings: TrustFinding[] = [...schemaFindings, ...authAnalysis.findings];
  // --registry names one file; otherwise the project's reviewed mappings and the package copy, project first.
  const registry = options.registry ? loadRegistry(resolve(options.registry)) : loadReviewedRegistry(options.projectRoot);
  const surfaceLags = matchingRegistryPackages(ir, registry).map((entry) =>
    surfaceLag(ir, entry.mappings, entry.package, entry.language),
  );
  const draft: TrustReport = {
    name: ir.name,
    version: ir.version,
    baseUrl: options.baseUrl,
    date: (options.now?.() ?? new Date()).toISOString().slice(0, 10),
    coverage: {
      probeable: candidates.length,
      probed: steps.length,
      skipped: candidates.length - steps.length,
      limit,
    },
    probed,
    authClasses: authAnalysis.assessments,
    findings,
    surfaceLag: surfaceLags,
    ...(waived.length ? { waivedOmissions: waived.map(omissionLine) } : {}),
    verdict: "",
    lines: [],
  };
  draft.verdict = trustVerdict(draft);
  draft.lines = formatTrust(draft).trimEnd().split("\n");
  return draft;
}

function specWireFindings(report: Pick<TrustReport, "findings">): SpecWireFinding[] {
  return report.findings.filter((finding): finding is SpecWireFinding => finding.kind === "spec-wire");
}

function authClassFindings(report: Pick<TrustReport, "findings">): AuthClassFinding[] {
  return report.findings.filter((finding): finding is AuthClassFinding => finding.kind === "auth-class");
}

function markdownCoverage(report: Pick<TrustReport, "coverage">): string {
  return `GET coverage: ${report.coverage.probed} of ${report.coverage.probeable} probeable operations\nGET not probed: ${report.coverage.skipped}`;
}

function markdownAuthAssessment(assessment: AuthClassAssessment): string {
  const counts = `accepted ${assessment.accepted.length}, refused ${assessment.refused.length}, non-voting ${assessment.nonVoting.length}`;
  const reason = assessment.reason ? `: ${assessment.reason}` : "";
  return `- ${assessment.state} \`${assessment.class.rule}\` (${counts})${reason}`;
}

function markdownAuthClasses(authClasses: AuthClassAssessment[]): string {
  if (!authClasses.length) return `${authClassSummary(authClasses)}\n\nNo probed operation formed an auth class.`;
  return `${authClassSummary(authClasses)}\n\n${authClasses.map(markdownAuthAssessment).join("\n")}`;
}

export function formatTrust(report: TrustReport): string {
  const schemaFindings = specWireFindings(report);
  const authFindings = authClassFindings(report);
  const lines = [
    "LOCKSTEP TRUST",
    "",
    `${report.name} ${report.version}`,
    `base ${report.baseUrl}`,
    `GET probes ${report.coverage.probed} of ${report.coverage.probeable}`,
    `GET not probed ${report.coverage.skipped}`,
    `spec-vs-wire ${schemaFindings.length}`,
    `auth-class ${authFindings.length}`,
    authClassSummary(report.authClasses),
    "",
    report.verdict,
    "",
  ];
  if (report.waivedOmissions?.length) {
    lines.push("Waived omissions, named by overlay waiveOmissions. Trust ran without them");
    for (const row of report.waivedOmissions) {
      lines.push(`  waived ${row}`);
    }
    lines.push("");
  }
  if (schemaFindings.length) {
    lines.push("Spec vs wire");
    for (const finding of schemaFindings.slice(0, 12)) {
      lines.push(`  ${finding.severity} ${finding.step}: ${finding.cause}`);
    }
    lines.push("");
  }
  if (authFindings.length) {
    lines.push("Auth class drift");
    for (const finding of authFindings.slice(0, 12)) {
      lines.push(`  ${finding.severity} ${finding.step}: ${finding.cause}`);
    }
    lines.push("");
  }
  if (report.surfaceLag.length) {
    for (const lag of report.surfaceLag) {
      lines.push(
        lag.mapping === "unavailable"
          ? `published client mapping unavailable (${lagLabel(lag)}): ${lag.reason}`
          : `published client covers ${lag.covered} of ${lag.total} operations (${lag.package})`,
      );
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function writeTrustFolder(out: string, report: TrustReport, token?: string): void {
  const extras = secretsFrom(token);
  const safe = redactValue(report, extras) as TrustReport;
  const schemaFindings = specWireFindings(safe);
  const authFindings = authClassFindings(safe);
  const coverage = markdownCoverage(safe);
  const authAssessment = markdownAuthClasses(safe.authClasses);
  mkdirSync(out, { recursive: true });
  const verdict = [
    "# Trust",
    "",
    `${safe.name} ${safe.version}`,
    "",
    safe.verdict,
    "",
    `Base URL: ${safe.baseUrl}`,
    coverage,
    `Spec-vs-wire findings: ${schemaFindings.length}`,
    `Auth-class findings: ${authFindings.length}`,
    authClassSummary(safe.authClasses),
    "",
    ...(safe.waivedOmissions?.length
      ? [
        "Waived omissions, named by overlay waiveOmissions. Trust ran without them:",
        ...safe.waivedOmissions.map((row) => `- ${row}`),
        "",
      ]
      : []),
    "This folder is for the integrator. It does not require an account.",
    "Only GET was sent. Tokens are not written here.",
    "",
  ].join("\n");
  writeFileSync(join(out, "VERDICT.md"), `${verdict}\n`);
  writeFileSync(join(out, "README.md"), `${verdict}\nRead spec-wire.md, auth-class.md, and surface-lag.md next.\n`);
  writeFileSync(
    join(out, "spec-wire.md"),
    schemaFindings.length
      ? `# Spec vs wire\n\n${coverage}\n\n${schemaFindings.map((item) => `- ${item.severity} ${item.step}: ${item.cause} (${buyerImpact(item.severity)})`).join("\n")}\n`
      : `# Spec vs wire\n\n${coverage}\n\nNo spec mismatches on the GETs that returned a body.\n`,
  );
  writeFileSync(
    join(out, "auth-class.md"),
    authFindings.length
      ? `# Auth class drift\n\n${coverage}\n\n${authFindings.map((item) => `- ${item.severity} ${item.step}: ${item.cause} (${buyerImpact(item.severity)})`).join("\n")}\n\n## Class assessment\n\n${authAssessment}\n`
      : `# Auth class drift\n\n${coverage}\n\n${authAssessment}\n`,
  );
  writeFileSync(
    join(out, "surface-lag.md"),
    safe.surfaceLag.length
      ? `# Surface lag\n\n${coverage}\n\n${safe.surfaceLag.map((lag) => formatSurfaceLag(lag)).join("\n")}`
      : `# Surface lag\n\n${coverage}\n\nNo published SDK in the adapter registry matched this spec.\n`,
  );
  writeFileSync(join(out, "report.json"), `${JSON.stringify(safe, null, 2)}\n`);
  writeFileSync(join(out, "report.html"), renderTrustHtml(safe));
  if (token && JSON.stringify(safe).includes(token)) {
    throw new Error("trust folder leaked a token");
  }
}

function renderTrustHtml(report: TrustReport): string {
  const findings = specWireFindings(report)
    .map((item) => `<li><strong>${escape(item.severity)}</strong> ${escape(item.step)}: ${escape(item.cause)}</li>`)
    .join("");
  const authFindings = authClassFindings(report)
    .map((item) => `<li><strong>${escape(item.severity)}</strong> ${escape(item.step)}: ${escape(item.cause)}</li>`)
    .join("");
  const authAssessments = report.authClasses
    .map((assessment) => {
      const counts = `accepted ${assessment.accepted.length}, refused ${assessment.refused.length}, non-voting ${assessment.nonVoting.length}`;
      const reason = assessment.reason ? `: ${escape(assessment.reason)}` : "";
      return `<li><strong>${escape(assessment.state)}</strong> <code>${escape(assessment.class.rule)}</code> (${counts})${reason}</li>`;
    })
    .join("");
  const lags = report.surfaceLag
    .map((lag) =>
      lag.mapping === "unavailable"
        ? `<li>${escape(lagLabel(lag))} mapping unavailable: ${escape(lag.reason)}</li>`
        : `<li>${escape(lagLabel(lag))} covers ${lag.covered} of ${lag.total}</li>`,
    )
    .join("");
  const probes = report.probed
    .map((row) => `<tr><td>GET</td><td>${escape(row.path)}</td><td>${row.status ?? ""}</td><td>${row.ok ? "ok" : "fail"}</td></tr>`)
    .join("");
  const waived = (report.waivedOmissions ?? []).map((row) => `<li>${escape(row)}</li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Lockstep trust · ${escape(report.name)}</title>
  <style>
    body { margin: 0; font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; color: #1f1f1f; background: #fdfdfd; }
    main { max-width: 800px; padding: 32px 24px; }
    h1 { font-size: 36px; letter-spacing: -0.03em; }
    .muted { color: #6f6f6f; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 8px; border-bottom: 1px solid #d8d8d8; }
  </style>
</head>
<body>
  <main>
    <p class="muted">LOCKSTEP · INTEGRATOR TRUST</p>
    <h1>${escape(report.name)}</h1>
    <p>${escape(report.verdict)}</p>
    <p class="muted">${escape(report.baseUrl)} · GET only · tokens are not written</p>
    <p>GET coverage: ${report.coverage.probed} of ${report.coverage.probeable} probeable operations. GET not probed: ${report.coverage.skipped}.</p>
    ${waived ? `<h2>Waived omissions</h2><p class="muted">Named by overlay waiveOmissions. Trust ran without them.</p><ul>${waived}</ul>` : ""}
    <h2>Probes</h2>
    <table><thead><tr><th>Method</th><th>Path</th><th>Status</th><th>Result</th></tr></thead><tbody>${probes}</tbody></table>
    <h2>Spec vs wire</h2>
    ${findings ? `<ul>${findings}</ul>` : "<p>No spec mismatches on the GETs that returned a body.</p>"}
    <h2>Auth class drift</h2>
    ${authFindings ? `<ul>${authFindings}</ul>` : ""}
    <p>${escape(authClassSummary(report.authClasses))}</p>
    ${authAssessments ? `<ul>${authAssessments}</ul>` : "<p>No probed operation formed an auth class.</p>"}
    <h2>Surface lag</h2>
    ${lags ? `<ul>${lags}</ul>` : "<p>No published SDK in the registry matched this spec.</p>"}
  </main>
</body>
</html>
`;
}

function escape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
