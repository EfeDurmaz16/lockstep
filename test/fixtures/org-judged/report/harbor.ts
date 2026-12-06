/**
 * Canned judged reports for the report, story, page, fleet view and dashboard tests. The fleet door read three
 * folders of test/fixtures/org-judged/core (node, python, opaque) against its harbor spec: every evidence line below
 * is a real line of those files, so the fleet view test can open each one as bench row FR-10 does. Nothing here
 * runs a reader: a report is what the judged tier would have produced, so each renderer is tested on its input.
 */
import { makeFinding, type Evidence, type Finding, type Severity } from "../../../../src/findings/index.js";
import type { OperationKey } from "../../../../src/match/key.js";
import type { JudgedKind } from "../../../../src/org/judged/kinds.js";
import { openLedger } from "../../../../src/org/judged/ledger.js";
import { PROBES } from "../../../../src/org/judged/probes.js";
import { score, SCORE_ALGORITHM, type CheckResult } from "../../../../src/org/judged/score.js";
import { JUDGE_VERSION, type JudgedFinding, type JudgedLedgerSummary, type JudgedLimits, type JudgedMatrix, type JudgedMatrixRow, type MatrixColumn, type NotJudged } from "../../../../src/org/judged/types.js";
import type { FixPlan } from "../../../../src/org/fix/plan.js";
import { buildFactsReport } from "../../../../src/org/report/facts.js";
import { buildMethod, type Correction } from "../../../../src/org/report/method.js";
import { buildReportModel, type JudgedReport, type ReportedReference } from "../../../../src/org/report/model.js";
import type { OrgInventory, OrgSurface } from "../../../../src/org/types.js";
import { inventoryOf, NO_GENERATOR, surface } from "../../org/facts/inventory.js";

export const GENERATED_AT = "2026-12-01T09:30:00.000Z";
/** The folders the fleet door read, relative to the repository root (the typed paths). */
export const CORE = "test/fixtures/org-judged/core";
export const SPEC_FILE = `${CORE}/spec/harbor.yaml`;
export const AGENT = "PR 10 agent, for founder review";

const LOCAL_REPO: OrgSurface["repo"] = { host: "github.com", owner: "", name: "", sha: "", defaultBranch: "" };

/** A fleet door folder: no repository, a package read from its manifest. */
function folder(label: string, language: string, pkg?: OrgSurface["package"], extra: Partial<OrgSurface> = {}): OrgSurface {
  return surface(`local/${label}`, {
    language,
    repo: LOCAL_REPO,
    generator: NO_GENERATOR,
    provenance: "first-party",
    because: [{ rule: "provenance:first-party", text: "typed on the command line" }],
    pushedAt: "",
    ...(pkg ? { package: pkg } : {}),
    ...extra,
  });
}

export function harborInventory(): OrgInventory {
  const surfaces = [
    folder("node", "javascript", { system: "npm", name: "harbor-node", version: "2.3.1", manifest: "package.json" }, { release: { state: "not-published", why: "no registry was asked (--no-registry)" } }),
    folder("python", "python", { system: "pypi", name: "harbor-py", version: "1.4.0", manifest: "pyproject.toml" }),
    folder("opaque", "javascript", { system: "npm", name: "harbor-opaque", version: "0.1.0", manifest: "package.json" }),
  ];
  return inventoryOf([{ id: "", name: "harbor", specs: [], surfaces }], {
    org: "harbor",
    logins: ["harbor"],
    input: { kind: "org", login: "harbor" },
    scannedAt: GENERATED_AT,
    limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, wallMs: 4_210, offline: false, complete: true },
  });
}

const column = (surfaceId: string, viewId: string, label: string, kind: MatrixColumn["kind"], judged: boolean, source: string): MatrixColumn => ({ family: "", surface: surfaceId, viewId, label, kind, judged, source });

export function harborColumns(): MatrixColumn[] {
  return [
    column("spec", "spec", "spec", "spec", true, SPEC_FILE),
    column("docs", "docs", "docs", "docs", true, `${CORE}/docs`),
    column("local/node", "sdk:node", "node", "sdk", true, `${CORE}/sdks/node`),
    column("local/python", "sdk:python", "python", "sdk", true, `${CORE}/sdks/python`),
    column("local/opaque", "sdk:opaque", "opaque", "sdk", false, `${CORE}/sdks/opaque`),
  ];
}

const N = "local/node";
const P = "local/python";

/** The harbor spec's 14 operations: who sends or documents each. */
export function harborMatrix(columns: MatrixColumn[] = harborColumns()): JudgedMatrix {
  const row = (key: string, presentIn: string[], missingIn: string[] = [], deprecated = false): JudgedMatrixRow => {
    const [verb, path] = key.split(" ") as [string, string];
    const judged = columns.filter((item) => item.kind === "sdk" && item.judged).map((item) => item.surface);
    const notConfirmed = judged.filter((id) => !presentIn.includes(id) && !missingIn.includes(id));
    return { family: "", key: key as OperationKey, verb, path, inReference: true, deprecated, presentIn: ["spec", ...presentIn], missingIn, notConfirmed };
  };
  const rows = [
    row("GET /v1/customers", [N, P]),
    row("POST /v1/customers", [N, P]),
    row("GET /v1/customers/{id}", [N, P]),
    row("PATCH /v1/customers/{id}", [P]),
    row("GET /v1/metrics", []),
    row("GET /v1/orders", ["docs", N, P]),
    row("POST /v1/orders", ["docs", N, P]),
    row("GET /v1/orders/{id}", ["docs", N, P], [], true),
    row("GET /v1/orders/{id}/items", [P]),
    row("POST /v1/orders/{id}/items", [P]),
    row("GET /v1/orders/{id}/receipt", [], [], true),
    row("POST /v1/shipments", [P], [N]),
    row("GET /v1/shipments/{id}", [P]),
    row("POST /v1/webhooks", [], [N, P]),
  ];
  return { columns, rows: rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.verb < b.verb ? -1 : a.verb > b.verb ? 1 : 0)) };
}

export interface KernelInput {
  kind: string;
  surface: string;
  operationKey?: string;
  evidence: Evidence[];
  severity?: Severity;
  anchors?: string[];
  blame?: Finding["blame"];
  code?: string;
}

export function kernel(input: KernelInput): Finding {
  return makeFinding({
    code: (input.code ?? `LS-READ-${input.kind.toUpperCase()}`) as Finding["code"],
    tool: "fleet",
    kind: input.kind,
    claim: `${input.surface}: ${input.kind}${input.operationKey ? ` on ${input.operationKey}` : ""}`,
    blame: input.blame ?? "sdk",
    subject: input.surface,
    ...(input.operationKey ? { operationKey: input.operationKey } : {}),
    evidence: input.evidence,
    severity: input.severity ?? "high",
    confidence: "high",
    ...(input.anchors ? { anchors: input.anchors } : {}),
  });
}

export const MEASURED = { n: 120, defect: 116, point: 0.967, lowerBound: 0.917, evidenceClass: "declared" as const, pooled: ["declared" as const, "inferred" as const] };

export function shown(kind: JudgedKind, finding: Finding, surfaceId: string, extra: Partial<JudgedFinding> = {}): JudgedFinding {
  return { finding, kind, family: "", surface: surfaceId, basis: "finding", disposition: "shown", shownSeverity: finding.severity, precision: { ...MEASURED, evidenceClass: finding.evidenceClass, pooled: [finding.evidenceClass] }, ...extra };
}

export function hidden(kind: JudgedKind, finding: Finding, surfaceId: string, because: NonNullable<JudgedFinding["hiddenBecause"]> = "kind-not-reliable", extra: Partial<JudgedFinding> = {}): JudgedFinding {
  return { finding, kind, family: "", surface: surfaceId, basis: "finding", disposition: "hidden", hiddenBecause: because, ...extra };
}

const specLine = (line: number, anchor: string): Evidence => ({ class: "declared", source: "spec", file: "spec/harbor.yaml", line, anchor });

/** PUT where the spec says PATCH: node's update, index.js line 18; the spec's path line 29. */
export function verbDrift(): Finding {
  return kernel({
    kind: "verb-drift",
    surface: N,
    operationKey: "PATCH /v1/customers/{id}",
    anchors: ["verb:PUT"],
    evidence: [{ class: "static-resolved", source: N, file: "index.js", line: 18, excerpt: 'update(id, p) { return this.req("PUT", `/v1/customers/${encodeURIComponent(id)}`, p); }' }, specLine(29, "paths./v1/customers/{id}.patch")],
  });
}

/** node sends no shipments: the absence proof cites the last request of its resource classes (line 23). */
export function missingShipments(): Finding {
  return kernel({
    kind: "missing-in-sdk",
    surface: N,
    operationKey: "POST /v1/shipments",
    severity: "medium",
    evidence: [{ class: "absence-proof", source: N, file: "index.js", line: 23, excerpt: 'create(p) { return this.req("POST", "/v1/orders", p); }' }, specLine(91, "paths./v1/shipments.post")],
  });
}

/** python calls metrics as an undocumented call: hidden, the kind is not yet reliable. */
export function undocumentedMetrics(): Finding {
  return kernel({ kind: "undocumented", surface: P, operationKey: "GET /v1/metrics", severity: "medium", evidence: [{ class: "static-lexical", source: P, file: "harbor_py/__init__.py", line: 36 }, specLine(105, "paths./v1/metrics.get")] });
}

function failingTest(finding: Finding, method: string, pathTemplate: string, line: number): FixPlan {
  return {
    kind: "failingTest",
    language: "ts",
    shape: method === "PATCH" ? "call" : "presence",
    file: `lockstep-tests/${finding.fingerprint}.test.mjs`,
    text: `// sends ${method} ${pathTemplate}\n`,
    runsWith: `node --test lockstep-tests/${finding.fingerprint}.test.mjs`,
    expectation: { method, pathTemplate, pathExample: pathTemplate.replace("{id}", "cus_123"), source: specLine(line, `paths.${pathTemplate}.${method.toLowerCase()}`) },
    proof: { state: "not-run" },
    prompt: `Make the SDK send ${method} ${pathTemplate} as the spec writes it.`,
  };
}

/** The omission facts: one operation no SDK sends, one the spec marks deprecated. */
function omissions(): JudgedFinding[] {
  const webhooks = kernel({ kind: "missing-in-sdk", surface: N, operationKey: "POST /v1/webhooks", severity: "medium", evidence: [{ class: "absence-proof", source: N, file: "index.js", line: 23 }, specLine(112, "paths./v1/webhooks.post")] });
  const receipt = kernel({ kind: "missing-in-sdk", surface: N, operationKey: "GET /v1/orders/{id}/receipt", severity: "medium", evidence: [{ class: "absence-proof", source: N, file: "index.js", line: 22 }, specLine(82, "paths./v1/orders/{id}/receipt.get")] });
  return [
    { finding: webhooks, kind: "endpoint-missing-in-sdk", family: "", surface: N, basis: "finding", disposition: "fact", omission: { reason: "absent-in-all-siblings", detail: "no judged SDK of the family sends it", evidence: [specLine(112, "paths./v1/webhooks.post")] } },
    { finding: receipt, kind: "endpoint-missing-in-sdk", family: "", surface: N, basis: "finding", disposition: "fact", omission: { reason: "deprecated-in-reference", detail: "deprecated: true", evidence: [specLine(86, "paths./v1/orders/{id}/receipt.get.deprecated")] } },
  ];
}

export function opaqueNotJudged(): NotJudged {
  return { family: "", surface: "local/opaque", probe: "read", code: "dynamic-dispatch", side: "source", detail: "routes are read from routes.json at run time", evidence: [{ class: "inferred", source: "local/opaque", file: "index.js", line: 1 }] };
}

export function sandboxNotJudged(): NotJudged {
  return { family: "", probe: "live-deprecation", code: "needs-sandbox", side: "input", detail: "", evidence: [] };
}

export function harborReference(): ReportedReference {
  return { family: "", from: { kind: "user-spec", link: SPEC_FILE }, operations: 14, coverage: 1, deprecatedCount: 2 };
}

const check = (id: string, outcome: CheckResult["outcome"], weight: CheckResult["weight"], note: string, findings: string[] = []): CheckResult => ({ id, family: "", outcome, basis: "finding", weight, note, evidence: [], findings, judged: [N, P], notJudged: ["local/opaque"] });

export function harborChecks(fingerprints: { verb?: string; missing?: string } = {}): CheckResult[] {
  return [
    check("reference-operations-in-sdks", fingerprints.missing ? "partial" : "pass", 10, "1 of 14 reference operations missing in 2 judged SDKs", fingerprints.missing ? [fingerprints.missing] : []),
    check("verb-and-path-agree", fingerprints.verb ? "fail" : "pass", 10, "1 operation sent with another verb", fingerprints.verb ? [fingerprints.verb] : []),
    check("no-deprecated-calls", "pass", 5, "0 deprecated operations called"),
    check("sdks-published", "unknown", 5, "the registry was not asked (--no-registry)"),
    check("types-agree", "unknown", 2.5, "no SDK snapshot reader for these languages"),
  ];
}

export function measuredLedger(): JudgedLedgerSummary {
  return {
    date: "2026-11-30",
    corpusHash: "c0ffee0123456789abcdef",
    reliable: [
      { kind: "verb-or-path-differs", at: "high", n: 120, defect: 116, lowerBound: 0.917 },
      { kind: "endpoint-missing-in-sdk", at: "medium", n: 64, defect: 60, lowerBound: 0.85 },
    ],
    notYetReliable: [{ kind: "sdk-calls-undocumented", n: 31, need: "60 labels of sdk-calls-undocumented at static-lexical or a weaker class; there are 31" }],
  };
}

export function emptyLedger(): JudgedLedgerSummary {
  const need = (kind: JudgedKind): { kind: JudgedKind; n: number; need: string } => ({ kind, n: 0, need: `60 labels of ${kind} at declared or a weaker class; there are none` });
  return { date: "", corpusHash: "", reliable: [], notYetReliable: (["endpoint-missing-in-sdk", "verb-or-path-differs", "sdk-calls-undocumented"] as const).map(need) };
}

export function harborLimits(extra: Partial<JudgedLimits> = {}): JudgedLimits {
  return { wallMs: 4_210, reads: 3, clones: 0, proofs: 0, complete: true, noKind: 0, passedUnexpectedly: 0, ...extra };
}

export interface ReportParts {
  inventory: OrgInventory;
  columns: MatrixColumn[];
  findings: JudgedFinding[];
  notJudged: NotJudged[];
  checks: CheckResult[];
  ledger: JudgedLedgerSummary;
  references: ReportedReference[];
  limits: JudgedLimits;
  corrections: Correction[];
  generatedAt: string;
  version: string;
}

/** A report from parts; any part not given is the main harbor report's. */
export function buildHarbor(parts: Partial<ReportParts> = {}): JudgedReport {
  const verb = verbDrift();
  const missing = missingShipments();
  const inventory = parts.inventory ?? harborInventory();
  const columns = parts.columns ?? harborColumns();
  const findings = parts.findings ?? [
    shown("verb-or-path-differs", verb, N, { fix: failingTest(verb, "PATCH", "/v1/customers/{id}", 29) }),
    shown("endpoint-missing-in-sdk", missing, N, { shownSeverity: "medium", precision: { n: 64, defect: 60, point: 0.938, lowerBound: 0.85, evidenceClass: "absence-proof", pooled: ["absence-proof", "static-lexical", "declared", "inferred"] }, fix: failingTest(missing, "POST", "/v1/shipments", 91) }),
    ...omissions(),
    hidden("sdk-calls-undocumented", undocumentedMetrics(), P),
  ];
  const checks = parts.checks ?? harborChecks({ verb: verb.fingerprint, missing: missing.fingerprint });
  const generatedAt = parts.generatedAt ?? GENERATED_AT;
  const version = parts.version ?? "0.4.0";
  const facts = buildFactsReport(inventory, { facts: [], notCompared: [] }, { version, now: new Date(generatedAt), command: `lockstep fleet node=${CORE}/sdks/node python=${CORE}/sdks/python opaque=${CORE}/sdks/opaque --spec ${SPEC_FILE} --no-registry --json` });
  const ran = new Map<string, string | true>([["sdk-sends-reference", true], ["release-state", "--no-registry"]]);
  const ledgerTable = parts.ledger?.reliable.length === 0 ? { schema: "lockstep.precision/v1" as const, corpusHash: "", date: "", cells: [] } : { schema: "lockstep.precision/v1" as const, corpusHash: "c0ffee0123456789abcdef", date: "2026-11-30", outputs: "a live run", cells: [{ kind: "verb-drift", evidenceClass: "declared" as const, n: 120, defect: 116, trueNotDefect: 2, false: 2, lowerBound: 0.917 }] };
  return buildReportModel(
    {
      tool: { name: "lockstep", version, judgeVersion: JUDGE_VERSION, scoreAlgorithm: SCORE_ALGORITHM },
      generatedAt,
      facts,
      references: parts.references ?? [harborReference()],
      findings,
      notJudged: parts.notJudged ?? [opaqueNotJudged(), sandboxNotJudged()],
      matrix: harborMatrix(columns),
      checks,
      score: score(checks),
      ledger: parts.ledger ?? measuredLedger(),
      method: buildMethod(PROBES, ran, openLedger(ledgerTable)),
      limits: parts.limits ?? harborLimits(),
    },
    { corrections: parts.corrections ?? [] },
  );
}

/** The main report: two shown findings on node, two omission facts, one hidden finding, opaque not read. */
export function harborReport(): JudgedReport {
  return buildHarbor();
}

/** No kind has labels yet: every finding-basis candidate is hidden, the facts stay. */
export function emptyLedgerReport(): JudgedReport {
  const verb = verbDrift();
  const missing = missingShipments();
  return buildHarbor({
    findings: [hidden("verb-or-path-differs", verb, N), hidden("endpoint-missing-in-sdk", missing, N), ...omissions(), hidden("sdk-calls-undocumented", undocumentedMetrics(), P)],
    checks: harborChecks(),
    ledger: emptyLedger(),
  });
}

/** Story template 1: node targets an older API version, and the missing shipments operation is grouped under it. */
export function inputLagReport(): JudgedReport {
  const lag = kernel({ kind: "api-version-lag", surface: N, blame: "sdk", evidence: [{ class: "registry-fact", source: N, file: "package.json", line: 1 }, specLine(3, "info.version")] });
  const missing = missingShipments();
  return buildHarbor({
    findings: [
      shown("api-version-lag", lag, N, { members: [missing.fingerprint], staleArtifact: { role: "sdk-generator-input", surface: N, what: "built from API version 2026-01-01 (package.json)", link: "https://github.com/harbor-labs/harbor-node/blob/0123456/package.json", against: { what: "the spec at version 2026-09-01", link: "https://github.com/harbor-labs/harbor-api/blob/0123456/openapi.yaml" } } }),
      hidden("endpoint-missing-in-sdk", missing, N, "grouped-under-cause", { cause: lag.fingerprint }),
    ],
  });
}

/** Story template 2: both SDKs still call an operation the docs mark deprecated, with no spec. */
export function deprecationReport(): JudgedReport {
  const docsLine: Evidence = { class: "declared", source: "docs", file: "orders.md", line: 13, excerpt: "This endpoint is deprecated and will be removed on 2027-03-01." };
  const node = kernel({ kind: "deprecated-still-shipped", surface: N, operationKey: "GET /v1/orders/{id}", evidence: [{ class: "static-resolved", source: N, file: "index.js", line: 22 }, docsLine] });
  const python = kernel({ kind: "deprecated-still-shipped", surface: P, operationKey: "GET /v1/orders/{id}", evidence: [{ class: "static-resolved", source: P, file: "harbor_py/__init__.py", line: 56 }, docsLine] });
  return buildHarbor({
    columns: harborColumns().filter((item) => item.kind !== "spec"),
    references: [{ family: "", from: { kind: "user-docs", link: `${CORE}/docs` }, operations: 3, coverage: 0.4, deprecatedCount: 1 }],
    findings: [shown("deprecated-still-shipped", node, N), shown("deprecated-still-shipped", python, P)],
  });
}

/** Story template 5: only one SDK could be read and the score is not measured. */
export function tooLittleReport(): JudgedReport {
  const columns = harborColumns().map((item) => (item.surface === P ? { ...item, judged: false } : item));
  return buildHarbor({
    columns,
    findings: [],
    notJudged: [opaqueNotJudged(), { family: "", surface: P, probe: "read", code: "unsupported-language", side: "reader", detail: "", evidence: [] }],
    checks: [check("reference-operations-in-sdks", "unknown", 10, "1 of 3 SDKs read"), check("verb-and-path-agree", "pass", 2.5, "")],
  });
}

/** Sibling SDKs name a response field differently (bench row DM-05 reads created and created_at). */
export function typesReport(): JudgedReport {
  const types = kernel({ kind: "field-name-differs", code: "LS-READ-TYPES-DIFFER", surface: P, operationKey: "GET /v1/orders/{id}", anchors: ["field:created", "field:created_at"], severity: "medium", evidence: [{ class: "static-resolved", source: P, file: "harbor_py/__init__.py", line: 56 }, { class: "static-resolved", source: N, file: "index.js", line: 22 }] });
  return buildHarbor({ findings: [shown("types-differ", types, P)] });
}

/** `count` shown findings across node and python, for the dashboard's size limit. */
export function bigReport(count: number): JudgedReport {
  const findings: JudgedFinding[] = [];
  for (let index = 0; index < count; index += 1) {
    const surfaceId = index % 2 ? P : N;
    const key = `POST /v1/resource${String(index).padStart(3, "0")}/items`;
    const finding = kernel({ kind: "missing-in-sdk", surface: surfaceId, operationKey: key, severity: "medium", evidence: [{ class: "absence-proof", source: surfaceId, file: surfaceId === N ? "index.js" : "harbor_py/__init__.py", line: surfaceId === N ? 23 : 59 }, specLine(91, `paths./v1/resource${index}.post`)] });
    findings.push(shown("endpoint-missing-in-sdk", finding, surfaceId, { shownSeverity: "medium", fix: failingTest(finding, "POST", key.split(" ")[1]!, 91) }));
  }
  return buildHarbor({ findings });
}
