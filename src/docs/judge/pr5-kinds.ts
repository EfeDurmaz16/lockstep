// PR 5 finding codes (src/judge/codes.ts CODES) to the v1 docs kinds (design PR 9 section 3.7, DocsIssue.kind).
// Data, read by the spec judge (stage E1) when it turns judgeWireRequest findings into DocsIssues. Every PR 5
// code is in exactly one of the two tables below; test/docs-types.test.ts holds the list against CODES.
import type { Finding } from "../../findings/types.js";
import type { DocsKindV1 } from "./types.js";

export interface Pr5KindRow {
  /** The v1 kind when the schema keyword does not pick one. */
  kind: DocsKindV1;
  /** A schema issue's keyword (the "keyword:<name>" anchor PR 5 writes) picks a more precise kind. */
  byKeyword?: Readonly<Record<string, DocsKindV1>>;
}

const VALUE_KEYWORDS: Readonly<Record<string, DocsKindV1>> = { enum: "invalid-enum", const: "invalid-enum" };

/** PR 5 codes a docs request block can draw, and the v1 kind each becomes. */
export const PR5_TO_DOCS_KIND: Readonly<Record<string, Pr5KindRow>> = Object.freeze({
  "LS-REQ-ROUTE": { kind: "unknown-endpoint" },
  "LS-REQ-METHOD": { kind: "wrong-method" },
  "LS-REQ-QUERY-UNDECLARED": { kind: "unknown-param" },
  "LS-REQ-PARAM-MISSING": { kind: "missing-required" },
  "LS-REQ-HEADER-MISSING": { kind: "missing-required" },
  "LS-REQ-PARAM-SCHEMA": { kind: "invalid-type", byKeyword: VALUE_KEYWORDS },
  "LS-REQ-HEADER-SCHEMA": { kind: "invalid-type", byKeyword: VALUE_KEYWORDS },
  "LS-REQ-BODY-SCHEMA": {
    kind: "invalid-type",
    byKeyword: { ...VALUE_KEYWORDS, required: "missing-required", additionalProperties: "unknown-field", unevaluatedProperties: "unknown-field" },
  },
  "LS-RES-FIELD-UNDECLARED": { kind: "unknown-response-field" },
  "LS-API-REJECTS-VALID": { kind: "execution-rejected" },
});

/** PR 5 codes with no v1 docs kind, and why. A judge that meets one keeps the PR 5 kind or drops it, as its row says. */
export const PR5_WITHOUT_DOCS_KIND: Readonly<Record<string, string>> = Object.freeze({
  "LS-REQ-OPERATION": "a block bound to one operation that reaches another: no v1 kind; keep the PR 5 kind wrong-operation",
  "LS-REQ-AUTH-MISSING": "docs samples often leave auth to prose: no v1 kind; keep the PR 5 kind when the judge reports it",
  "LS-REQ-AUTH-PLACEMENT": "no v1 kind; keep the PR 5 kind auth-placement",
  "LS-REQ-CONTENT-TYPE": "no v1 kind; keep the PR 5 kind request-content-type",
  "LS-REQ-BODY-UNDECLARED": "no v1 kind; keep the PR 5 kind body-undeclared",
  "LS-REQ-QUERY-STYLE": "a spelling question, not a docs contradiction: no v1 kind",
  "LS-REQ-PATH-VALUE": "compares the wire to a call input; a docs block has no separate input",
  "LS-REQ-QUERY-VALUE": "compares the wire to a call input; a docs block has no separate input",
  "LS-REQ-NOT-SENT": "about a subject that ran; a static docs request is never sent",
  "LS-REQ-INPUT-REFUSED": "about a subject that ran; a static docs request is never sent",
  "LS-REQ-TEXT-SPELLING": "advisory spelling note: no v1 kind",
  "LS-REQ-BODY-MISSING": "no v1 kind; keep the PR 5 kind body-missing",
  "LS-REQ-BODY-MALFORMED": "no v1 kind; keep the PR 5 kind body-malformed",
  "LS-REQ-BODY-FIELD-DROPPED": "compares the wire to a call input; a docs block has no separate input",
  "LS-REQ-BODY-FIELD-CHANGED": "compares the wire to a call input; a docs block has no separate input",
  "LS-REQ-BODY-FIELD-ADDED": "compares the wire to a call input; a docs block has no separate input",
  "LS-REQ-READONLY-SENT": "no v1 kind; keep the PR 5 kind readonly-sent",
  "LS-RES-STATUS-UNDECLARED": "response side: a recorded response, not a docs sample",
  "LS-RES-CONTENT-TYPE": "response side: a recorded response, not a docs sample",
  "LS-RES-HEADER-MISSING": "response side: a recorded response, not a docs sample",
  "LS-RES-SCHEMA": "response side; a response sample is judged by judge/spec.ts on its own rules (unknown-response-field)",
  "LS-RES-PAGINATION": "response side: a recorded response, not a docs sample",
  "LS-RES-WRITEONLY-RETURNED": "response side: a recorded response, not a docs sample",
  "LS-API-ROUTE-MISSING": "a live answer; the docs code is LS-DOCS-ROUTE-GONE-LIVE (judge/live.ts)",
  "LS-API-AUTH-REQUIRED": "a live answer; the docs code is LS-DOCS-AUTH-LIVE (judge/live.ts)",
  "LS-ATT-UNSAFE-REPEATED": "attempts judge: about a retrying subject",
  "LS-ATT-KEY-MISSING": "attempts judge: about a retrying subject",
  "LS-ATT-KEY-UNSTABLE": "attempts judge: about a retrying subject",
  "LS-ATT-NO-RETRY": "attempts judge: about a retrying subject",
  "LS-ATT-RETRY-AFTER-IGNORED": "attempts judge: about a retrying subject",
  "LS-ATT-TOO-MANY": "attempts judge: about a retrying subject",
  "LS-ATT-BODY-CHANGED": "attempts judge: about a retrying subject",
  "LS-ATT-RETRIED-4XX": "attempts judge: about a retrying subject",
  "LS-DEC-THREW-ON-SUCCESS": "decode judge: about an SDK's returned value",
  "LS-DEC-FORWARD-COMPAT": "decode judge: about an SDK's returned value",
  "LS-DEC-ERROR-STATUS-LOST": "decode judge: about an SDK's returned value",
  "LS-DEC-ERROR-SWALLOWED": "decode judge: about an SDK's returned value",
  "LS-DEC-FIELD-DROPPED": "decode judge: about an SDK's returned value",
  "LS-DEC-VALUE-CHANGED": "decode judge: about an SDK's returned value",
  "LS-DEC-ITEMS-DROPPED": "decode judge: about an SDK's returned value",
  "LS-DEC-EMPTY-RESULT": "decode judge: about an SDK's returned value",
  "LS-TYPE-FIELD-MISSING": "static TypeScript check of a kit's return types",
  "LS-TYPE-FIELD-UNDECLARED": "static TypeScript check of a kit's return types",
  "LS-KIT-COMPILE": "about a kit; a snippet that does not compile is LS-DOCS-SAMPLE-DOES-NOT-COMPILE (judge/run.ts)",
  "LS-KIT-CONSTRUCT-DROPPED": "about a kit's input type",
  "LS-KIT-NOT-JUDGED": "about a package read",
  "LS-FLOW-STATUS": "authored flows only",
  "LS-FLOW-NOT-GONE": "authored flows only",
  "LS-SPEC-KEYWORD-NOT-JUDGED": "about the spec, raised by the engine itself",
  "LS-SPEC-EXAMPLE-INVALID": "about the spec's own examples",
});

/** v1 docs kinds no PR 5 code produces, and the judge that does. */
export const DOCS_KINDS_WITHOUT_PR5_CODE: Readonly<Partial<Record<DocsKindV1, string>>> = Object.freeze({
  "required-mismatch": "judge/spec.ts: a parameter table marks a field required or optional against the spec",
  "unknown-sdk-method": "judge/sdk.ts",
  "unknown-sdk-argument": "judge/sdk.ts",
  "missing-sdk-argument": "judge/sdk.ts",
  "invalid-sdk-value": "judge/sdk.ts",
  "unknown-cli-command": "judge/cli.ts",
  "unknown-cli-flag": "judge/cli.ts",
});

/** The v1 docs kind of a PR 5 finding, or undefined when its code has none (PR5_WITHOUT_DOCS_KIND). */
export function docsKindOf(finding: Pick<Finding, "code" | "anchors">): DocsKindV1 | undefined {
  const row = PR5_TO_DOCS_KIND[finding.code];
  if (!row) return undefined;
  const keyword = finding.anchors?.find((anchor) => anchor.startsWith("keyword:"))?.slice("keyword:".length);
  return (keyword !== undefined ? row.byKeyword?.[keyword] : undefined) ?? row.kind;
}
