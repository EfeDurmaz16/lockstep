#!/usr/bin/env node
// One-time import of the drift-matrix plants: one concrete planted drift per cell of the matrix,
// with the regrade's recorded caught or missed at 9338690, and the 12 findings of the reviewed
// hand-written-SDK audit with the blame they should carry. Run from the repo root after
// `pnpm build:bench`:
//   node bench/truth/import/drift-matrix.mjs <regrade-evidence>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fromAuditJson } from "../../../dist/src/findings/legacy/index.js";

const evidence = process.argv[2];
if (!evidence) throw new Error("usage: drift-matrix.mjs <regrade-evidence>");
const OUT = join(process.cwd(), "bench", "data", "labels", "wire", "drift-matrix");
mkdirSync(join(OUT, "recorded"), { recursive: true });
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const LABELED_AT = "2026-11-17";
const BY = "regrade grader (drift-matrix), every plant measured; the verifying agent re-ran the key cells";

// [cell, plant id, what was planted, tool that should catch it, caught at 9338690, note]
const PLANTS = [
  ["spec-vs-api", "toggle-rename", "the live API renames Customer.email", "check --against, trust, audit", true, "check FAIL, trust 1 finding, audit 18 findings"],
  ["spec-vs-api", "toggle-nullable", "the live API returns null for a non-nullable field", "check --against, trust, audit", true, "trust 1 critical"],
  ["spec-vs-api", "toggle-type", "the live API returns Order.total as a string", "check --against, trust, audit", true, "trust medium listOrders $.data[0].total; audit gives 18 findings for one cause"],
  ["spec-vs-api", "toggle-extra", "the live API adds Customer.tier, not in the spec", "check --against, trust, audit", false, "INCONCLUSIVE; caught only by record, import har, diff by hand"],
  ["spec-vs-api", "toggle-cursor", "the live API drops the cursor", "check --against, trust, audit", false, "INCONCLUSIVE"],
  ["spec-vs-api", "toggle-removed", "the live API removes an endpoint (404)", "check --against, trust, audit", false, "an emulator gap, never red"],
  ["spec-vs-api", "toggle-auth", "a public endpoint now answers 401", "check --against, trust, audit", false, "an emulator gap; trust notes a 401 and exits 0"],
  ["spec-vs-api", "toggle-status", "createX answers 200 where the spec says 201", "check --against, trust, audit", false, "INCONCLUSIVE; with expect added by hand: 3 findings, blamed on the client"],
  ["spec-vs-kit", "tamper-spec", "tier added to openapi.yaml, no regenerate", "verify", true, "27 of 131 drifted, state spec"],
  ["spec-vs-kit", "tamper-pypath", "Python create path edited to /v1/customer", "verify", true, "edited"],
  ["spec-vs-kit", "tamper-pysame", "same-length edit customers to customerz", "verify", true, "edited (hash)"],
  ["spec-vs-kit", "tamper-cli", "cli.ts catalog path edited", "verify", true, "edited"],
  ["spec-vs-kit", "tamper-mcpserver", "mcp-server.ts operation path edited", "verify", true, "edited"],
  ["spec-vs-kit", "tamper-mcpts", "mcp.ts catalog path edited", "verify", true, "edited"],
  ["spec-vs-kit", "tamper-readme", "README.md example method edited", "verify", true, "edited"],
  ["spec-vs-kit", "tamper-gopath", "go/customers.go path edited", "verify", true, "edited"],
  ["spec-vs-kit", "tamper-dist", "compiled dist/sdk.mjs edited, source untouched", "verify", true, "edited"],
  ["spec-vs-kit", "tamper-planted", "src/harbor/_planted.py added by hand", "verify", true, "untracked, with a git rm fix"],
  ["spec-vs-kit", "tamper-deleted", "go/health.go deleted", "verify", true, "missing, but the cause names a Lockstep version mismatch (wrong cause)"],
  ["spec-vs-hand-sdk", "hand-ts-put-for-patch", "harbor-node sends PUT for PATCH /v1/customers/{id}", "audit with reviewed adapters", true, "critical request method: HTTP PATCH, client PUT"],
  ["spec-vs-hand-sdk", "hand-py-singular-shipment", "harbor_py posts to /v1/shipment", "audit with reviewed adapters", true, "critical request path"],
  ["spec-vs-hand-sdk", "hand-py-phone-null", "harbor_py sends phone: null", "audit with reviewed adapters", true, "request body $.phone: HTTP missing, client null"],
  ["spec-vs-hand-sdk", "hand-py-created-renamed", "harbor_py renames created_at to created", "audit with reviewed adapters", true, "$.created_at renamed to $.created"],
  ["spec-vs-hand-sdk", "hand-py-create-order-status", "harbor_py orders.create cannot send status", "audit with reviewed adapters", true, "client failed while HTTP succeeded"],
  ["spec-vs-hand-sdk", "hand-ts-page-for-cursor", "harbor-node pages by page, the spec by cursor", "audit with reviewed adapters", true, "request query cursor: HTTP 2, client missing"],
  ["spec-vs-hand-sdk", "hand-py-drops-status-filter", "harbor_py drops the status filter on listOrders", "audit with reviewed adapters", true, "request query status: HTTP paid, client missing"],
  ["spec-vs-hand-sdk", "hand-missing-ops", "both SDKs miss getHealth, addOrderItem and createShipment (TS)", "audit with reviewed adapters", true, "5 findings, blamed on the harness instead of the SDK"],
  ["spec-vs-hand-sdk", "hand-dts-lacks-phone", "the harbor-node .d.ts Customer has no phone", "audit with reviewed adapters, types", false, "missed by every command"],
  ["sdk-vs-sdk", "sdk-put-vs-patch", "node PUT, python PATCH on /customers/{id}", "fleet", true, "F01 high"],
  ["sdk-vs-sdk", "sdk-page-vs-cursor", "node page, python cursor on GET /orders", "fleet", true, "F05 medium"],
  ["sdk-vs-sdk", "sdk-singular-shipment", "POST /shipment only in python", "fleet", true, "F06 low, not linked to the missing /shipments"],
  ["sdk-vs-sdk", "sdk-created-vs-created-at", "created vs created_at in the response", "fleet", false, "not a route; only audit per client sees it"],
  ["docs-vs-api", "docs-api-removed", "a docs curl example on an endpoint the live API removed", "docs-check --base-url", false, "404 read as the example's id does not exist; route accepted"],
  ["docs-vs-api", "docs-api-renamed", "the live API renamed status to state", "docs-check --base-url", false, "200 accepted"],
  ["docs-vs-api", "docs-api-auth", "public /v1/health now 401", "docs-check --base-url", false, "docs-check sends LOCKSTEP_TOKEN, so it never sees the 401"],
  ["docs-vs-sdk", "docs-sdk-method", "docs call harbor.customers.fetch", "docs-check --sdk", true, "unknown-sdk-method line 17"],
  ["docs-vs-sdk", "docs-sdk-field", "docs read customer.full_name", "docs-check --sdk", true, "unknown-response-field line 26"],
  ["docs-vs-sdk", "docs-sdk-argument", "docs pass Python expand=True", "docs-check --sdk", true, "unknown-sdk-argument line 34"],
  ["docs-vs-spec", "docs-spec-enum", "curl sends status pending", "docs-check --spec", true, "invalid-enum, corrected curl"],
  ["docs-vs-spec", "docs-spec-json-field", "a JSON sample has grand_total", "docs-check --spec", true, "unknown-response-field, did you mean total"],
  ["cli-vs-sdk", "cli-drops-email-sampled", "the generator drops email from CLI JSON (customers get, sampled)", "check", true, "Check 2 FAIL"],
  ["cli-vs-sdk", "cli-drops-carrier-unsampled", "the generator drops carrier from CLI JSON (shipments, not sampled)", "check", false, "Check 2 PASS"],
  ["cli-vs-sdk", "cli-hand-wrong-path", "a hand-written CLI calls GET /v1/customer/{id}", "fleet", true, "F08 low"],
  ["mcp-vs-sdk", "mcp-drops-email", "the generator drops email from MCP server results", "check", false, "check PASS; only the lab mcp-eval catches it"],
  ["published-vs-generated", "published-ts-put", "a published TS SDK copy sends PUT for PATCH", "fleet", true, "F01 high"],
  ["published-vs-generated", "published-py-path", "a published Python package copy with a path edit", "fleet", false, "not judged: extraction confidence low on Lockstep's own Python layout"],
];
const CONTROLS = [
  ["spec-vs-api", "toggle-none", "no drift", "check --against", "false red: INCONCLUSIVE, exit 1 on a clean API"],
  ["docs-vs-sdk", "docs-sdk-control-1", "a correct docs example", "docs-check --sdk", "ok"],
  ["docs-vs-sdk", "docs-sdk-control-2", "a correct docs example", "docs-check --sdk", "ok"],
];
const cases = PLANTS.map(([cell, id, planted, tool, caught, note]) => ({
  id,
  cell,
  planted,
  tool,
  input: { kind: "recorded-output", ref: `regrade-evidence/drift-matrix (${cell})` },
  expect: [{ id: `${id}/reported`, match: { kind: id }, class: "defect", note: planted }],
  judged: [],
  recorded: { at: "9338690", caught, note },
  provenance: "planted",
  labeledBy: BY,
  labeledAt: LABELED_AT,
}));

// The reviewed hand-written-SDK audit: 12 findings, all true drifts, and the blame each should carry.
const report = JSON.parse(readFileSync(join(evidence, "drift-matrix", "handsdk", "audit-reviewed-new", "report.json"), "utf8"));
const trimmed = { findings: report.findings.map(({ id, title, severity, class: findingClass, client, clientId, scenario, step, stepId, operationId, cause, difference, confidence }) => ({ id, title, severity, class: findingClass, client, clientId, scenario, step, ...(stepId ? { stepId } : {}), operationId, cause, ...(difference ? { difference } : {}), ...(confidence ? { confidence } : {}) })) };
write(join(OUT, "recorded", "audit-reviewed.audit.json"), trimmed);
const kernel = fromAuditJson(trimmed);
const findings = trimmed.findings.map((row, index) => {
  const missing = /no adapter for/.test(row.cause ?? "");
  return { recordedId: row.id, fingerprint: kernel[index].fingerprint, class: "defect", expectedBlame: "sdk", recordedBlame: kernel[index].blame, kind: kernel[index].kind, evidenceClass: kernel[index].evidenceClass, note: missing ? "a missing operation: the SDK's defect, recorded as the harness's" : "a planted drift the reviewed adapter surfaced" };
});
write(join(OUT, "plants.json"), {
  schema: "bench.labels/v1",
  id: "wire/drift-matrix/plants",
  level: "wire",
  tool: "audit",
  source: "regrade/drift-matrix.md (plants table, R1 to R8) and regrade-evidence/drift-matrix (api-drift, kit, hand, handsdk, docsx, fleet-*), all measured at 9338690; imported by bench/truth/import/drift-matrix.mjs",
  provenance: "planted",
  labeledBy: BY,
  labeledAt: LABELED_AT,
  note: "One case per planted drift; recorded.caught is the regrade's measurement, not a re-run. The plant fixtures themselves (proxy toggles, tampered kits, hand-written SDKs, docs pages) are rebuilt by the drift-matrix criteria; the hand-written Harbor SDKs are committed under bench/criteria/published-audit/fixtures.",
  counts: { plants: cases.length, caught: cases.filter((row) => row.recorded.caught).length, controls: CONTROLS.length, findings: findings.length },
  cases,
  controls: CONTROLS.map(([cell, id, planted, tool, note]) => ({ cell, id, planted, tool, recorded: { at: "9338690", note } })),
  findings,
});
process.stdout.write(`drift-matrix: ${cases.length} plants (${cases.filter((row) => row.recorded.caught).length} caught at 9338690), ${CONTROLS.length} controls, ${findings.length} blame-labeled findings\n`);
