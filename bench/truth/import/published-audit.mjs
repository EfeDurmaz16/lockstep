#!/usr/bin/env node
// One-time import of the published-SDK-audit truth from the 2026-11-17 regrade evidence. Run from
// the repo root after `pnpm build:bench`:
//   node bench/truth/import/published-audit.mjs <regrade-evidence>/published-sdk-audit
// Writes wire/published-audit/{adapt-ops,findings}.json and recorded/. The rulings are the
// regrade's hand checks (regrade/published-sdk-audit.md and its verification), applied here once.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fromAuditJson } from "../../../dist/src/findings/legacy/index.js";

const evidence = process.argv[2];
if (!evidence) throw new Error("usage: published-audit.mjs <regrade-evidence>/published-sdk-audit");
const OUT = join(process.cwd(), "bench", "data", "labels", "wire", "published-audit");
mkdirSync(join(OUT, "recorded"), { recursive: true });
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const read = (path) => JSON.parse(readFileSync(join(evidence, path), "utf8"));
const LABELED_AT = "2026-11-17";
const BY = "regrade grader (published-sdk-audit): recorder wire truth plus hand checks against SDK source; the verifying agent re-ran the non-wire rows";
const envelope = (id, tool, source, provenance) => ({ schema: "bench.labels/v1", id, level: "wire", tool, source, provenance, labeledBy: BY, labeledAt: LABELED_AT });

// ------------------------------------------------------------------------------------------------
// adapt-ops: per operation of today's spec, the SDK method that sends it (null: no method does).
// ------------------------------------------------------------------------------------------------

// Rows the recorder could not reach, and recorder blind spots, settled by source and stub runs
// in the regrade and its verification.
const OVERRIDES = {
  "stripe-ts": {
    "GET /v1/payment_methods": { target: "paymentMethods.list", tag: "resource-binding", note: "PaymentMethods.js:11-57 sends it; the recorder never called paymentMethods.*" },
    "POST /v1/payment_methods": { target: "paymentMethods.create", tag: "resource-binding", note: "PaymentMethods.js:11-57" },
    "GET /v1/payment_methods/{payment_method}": { target: "paymentMethods.retrieve", tag: "resource-binding", note: "PaymentMethods.js:11-57" },
    "POST /v1/payment_methods/{payment_method}": { target: "paymentMethods.update", tag: "resource-binding", note: "PaymentMethods.js:11-57" },
    "POST /v1/payment_methods/{payment_method}/attach": { target: "paymentMethods.attach", tag: "resource-binding", note: "PaymentMethods.js:11-57" },
    "POST /v1/payment_methods/{payment_method}/detach": { target: "paymentMethods.detach", tag: "resource-binding", note: "PaymentMethods.js:11-57" },
    "GET /v1/billing/credit_balance_summary": { target: "billing.creditBalanceSummary.retrieve", tag: "resource-binding", note: "Billing/CreditBalanceSummary.js:11" },
    "GET /v1/account": { target: "accounts.retrieve", note: "accounts.retrieve sends GET /v1/account when id is not a string (cjs/resources/Accounts.js:27); accounts.retrieveCurrent also sends it" },
  },
  "openai-ts": {
    "POST /organization/certificates/activate": { tag: "verb-in-options" },
    "POST /organization/certificates/deactivate": { tag: "verb-in-options" },
    "POST /organization/projects/{project_id}/certificates/activate": { tag: "verb-in-options" },
    "POST /organization/projects/{project_id}/certificates/deactivate": { tag: "verb-in-options" },
    "POST /fine_tuning/checkpoints/{fine_tuned_model_checkpoint}/permissions": { tag: "verb-in-options" },
    "POST /vector_stores/{vector_store_id}/search": { tag: "verb-in-options" },
    "POST /embeddings": { tag: "helper-module", note: "embeddings.create calls createEmbedding(this._client, ...) in another module" },
    "POST /agents/sessions": { tag: "other-indirect", note: "overload or helper not followed (INFERRED in the regrade); a stub run by the verifier saw beta.agents.sessions.create send POST" },
    "GET /agents/sessions/{session_id}/subagents/{subagent_id}/turns/{turn_id}/items": { tag: "other-indirect", note: "a stub run by the verifier saw the method send GET" },
  },
};
const SDKS = [
  { id: "resend-ts", package: "npm:resend@6.38.1", spec: "resend", grades: "grades/resend-ts.json", adapt: "runs/resend-ts/.lockstep/adapt/resend-ts.json", inSample: true },
  { id: "openai-ts", package: "npm:openai@7.57.0", spec: "openai", grades: "grades/openai-ts.json", adapt: "runs/openai-ts/.lockstep/adapt/openai-ts.json", inSample: false },
  { id: "stripe-ts", package: "npm:stripe@23.1.0", spec: "stripe-2026-11-17", grades: "grades/stripe-ts.json", adapt: "runs/stripe-ts/.lockstep/adapt/stripe-ts.json", inSample: false },
];
const sdks = [];
for (const sdk of SDKS) {
  const grades = read(sdk.grades);
  const overrides = OVERRIDES[sdk.id] ?? {};
  const ops = grades.rows.map((row) => {
    const [method, ...rest] = row.op.split(" ");
    const path = rest.join(" ");
    const over = overrides[row.op] ?? {};
    let target;
    let basis;
    if (row.class === "correct") [target, basis] = [row.adapt, "recorder"];
    else if (row.class === "unverified-no-request" || row.class === "mapped-but-no-sdk-method") [target, basis] = [row.adapt, "source-and-stub-run"];
    else if (row.class === "false-stale") [target, basis] = [row.truth[0], "recorder"];
    else if (row.class === "true-stale") [target, basis] = [null, "recorder-and-grep"];
    else if (row.class === "wrong-method-exists") [target, basis] = [row.adapt, "source"];
    else throw new Error(`${sdk.id} ${row.op}: unhandled grade class ${row.class}`);
    if ("target" in over) [target, basis] = [over.target, "source"];
    return { method, path, operationId: row.operationId, target, basis, ...(over.tag ? { tag: over.tag } : {}), ...(over.note ? { note: over.note } : {}) };
  });
  const adapt = read(sdk.adapt);
  write(join(OUT, "recorded", `${sdk.id}.adapt.json`), {
    coverage: { total: adapt.coverage.total, byRoute: adapt.coverage.byRoute, missing: adapt.coverage.missing, sdkOnly: adapt.coverage.sdkOnly, readable: adapt.coverage.readable, version: adapt.coverage.version },
    mappings: adapt.mappings.map(({ method, path, target, confidence, evidence }) => ({ method, path, ...(target ? { target } : {}), confidence, evidence })),
  });
  sdks.push({ id: sdk.id, package: sdk.package, spec: sdk.spec, inSample: sdk.inSample, ops });
}
const sent = sdks.flatMap((sdk) => sdk.ops).filter((op) => op.target).length;
write(join(OUT, "adapt-ops.json"), {
  ...envelope(
    "wire/published-audit/adapt-ops",
    "adapt",
    "regrade-evidence/published-sdk-audit/grades/{resend,openai,stripe}-ts.json (grade2.py over the first run's recorder truth), hand checks in handcheck/ and regrade/published-sdk-audit.md, stub runs in the verification; imported by bench/truth/import/published-audit.mjs",
    "recorded",
  ),
  note: "Every operation of today's spec (142 + 388 + 612). The regrade's headline 806 is the mapped count on the first run's smaller operation sets (142 + 374 + 339); those subsets are not marked per row in the evidence. resend-ts is in-sample (adapt v2 was tuned on it).",
  counts: { operations: sdks.reduce((sum, sdk) => sum + sdk.ops.length, 0), sentBySdk: sent, regradeHeadline: { oldSetOperations: 855, mapped: 806, correctByWire: 794, correctBySource: 12 } },
  sdks,
});

// ------------------------------------------------------------------------------------------------
// findings: every audit finding of the zero-hand-input Resend runs, ruled by root cause.
// ------------------------------------------------------------------------------------------------

/** [test, class, rootCause]: the regrade's hand triage of the 23 npm and 75 PyPI findings. */
const RULES = [
  [(f) => /^audiences\//.test(f.operationId ?? "") && /\/segments\b/.test(f.cause ?? ""), "defect", "audiences-sent-to-segments"],
  [(f) => /^audiences\//.test(f.operationId ?? "") && /no adapter for audiences/.test(f.cause ?? ""), "defect", "audiences-sent-to-segments"],
  [(f) => f.clientId === "resend-ts" && /^topics\/list/.test(f.operationId ?? ""), "defect", "topics-list-takes-no-limit"],
  [(f) => /walk evidence/.test(f.cause ?? ""), "false", "adapter-cannot-walk-pages"],
  [(f) => /fallback_value/.test(f.cause ?? "") && f.clientId === "resend-py" && /client failed/.test(f.cause ?? ""), "defect", "py-keyerror-on-optional-field"],
  [(f) => /fallback_value|data loss|client missing/.test(f.cause ?? "") && f.clientId === "resend-ts", "false", "sdk-camelcase-response-mapping"],
  [(f) => /content-type/.test(f.cause ?? "") && f.clientId === "resend-ts", "false", "scenario-had-no-body"],
  [(f) => /path encoding/.test(f.cause ?? ""), "false", "unresolved-scenario-capture"],
  [(f) => /request header content-type: HTTP absent, client "?application\/json/.test(f.cause ?? ""), "true-not-defect", "get-sends-empty-json-body"],
  [(f) => /\$\.(webhook_id|broadcast_id): HTTP missing/.test(f.cause ?? ""), "true-not-defect", "path-param-repeated-in-body"],
  [(f) => /\$\.file: HTTP/.test(f.cause ?? ""), "false", "unresolved-scenario-capture"],
  [(f) => /\$\.http_headers: HTTP missing/.test(f.cause ?? ""), "true-not-defect", "sdk-adds-http-headers"],
];
function rule(finding) {
  for (const [test, label, cause] of RULES) if (test(finding)) return { label, cause };
  throw new Error(`no ruling for ${finding.id} ${finding.clientId}: ${finding.cause}`);
}
const trimAudit = (report, keep) => ({
  findings: report.findings.filter(keep).map(({ id, title, severity, class: findingClass, client, clientId, scenario, step, stepId, operationId, cause, difference, confidence }) => ({
    id,
    title,
    severity,
    class: findingClass,
    client,
    clientId,
    scenario,
    step,
    ...(stepId ? { stepId } : {}),
    operationId,
    cause,
    ...(difference ? { difference } : {}),
    ...(confidence ? { confidence } : {}),
  })),
});
function labelRun(id, pkg, recordedFile, report, keep) {
  const trimmed = trimAudit(report, keep);
  write(join(OUT, "recorded", recordedFile), trimmed);
  const kernel = fromAuditJson(trimmed);
  const findings = trimmed.findings.map((raw, index) => {
    const { label, cause } = rule(raw);
    const finding = kernel[index];
    return { fingerprint: finding.fingerprint, class: label, rootCause: cause, severity: finding.severity, kind: finding.kind, evidenceClass: finding.evidenceClass, recordedId: raw.id };
  });
  return { id, package: pkg, spec: "resend", recorded: `recorded/${recordedFile}`, findings, rootCauses: [...new Set(findings.map((row) => row.rootCause))].length };
}
const npm = read("runs/e2e-resend/audit-out/report.json");
const both = read("runs/e2e-resend/audit-out-both/report.json");
const old = read("runs/e2e-resend-old/audit-out/report.json");
const runs = [
  labelRun("resend-npm", "npm:resend@6.38.1", "resend-npm.audit.json", npm, () => true),
  labelRun("resend-pypi", "pypi:resend==2.51.0", "resend-pypi.audit.json", both, (finding) => finding.clientId === "resend-py"),
];
const reviewed = labelRun("resend-npm-reviewed", "npm:resend@6.38.1", "resend-npm-reviewed.audit.json", old, () => true);
const counts = (rows) => rows.reduce((acc, row) => ({ ...acc, [row.class]: (acc[row.class] ?? 0) + 1 }), {});
write(join(OUT, "findings.json"), {
  ...envelope(
    "wire/published-audit/findings",
    "audit",
    "regrade-evidence/published-sdk-audit/runs/e2e-resend/{audit-out,audit-out-both}/report.json and runs/e2e-resend-old/audit-out/report.json at 9338690, hand triage in regrade/published-sdk-audit.md ('Findings and how many are real'); imported by bench/truth/import/published-audit.mjs",
    "observed-live",
  ),
  note: "The PyPI findings come from the run that audited both clients; they are the resend-py client's rows. The reviewed run used the first run's hand-written adapters and scenarios, so the criteria do not re-run it.",
  runs,
  reviewedRuns: [{ ...reviewed, note: "hand-written adapters and scenarios of the first run; not reproducible by init, adapt, propose" }],
  counts: { "resend-npm": counts(runs[0].findings), "resend-pypi": counts(runs[1].findings), "resend-npm-reviewed": counts(reviewed.findings) },
  // A flat copy of runs[].findings, for readers that take one list (cold-start/CS-03).
  findings: runs.flatMap((run) => run.findings.map(({ fingerprint, class: label, rootCause }) => ({ fingerprint, class: label, rootCause, run: run.id }))),
});
process.stdout.write(`published-audit: ${sdks.map((sdk) => `${sdk.id} ${sdk.ops.length}`).join(", ")} ops (${sent} sent); findings ${runs.map((run) => `${run.id} ${run.findings.length}`).join(", ")}, reviewed ${reviewed.findings.length}\n`);
