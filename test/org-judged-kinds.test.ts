// The judged kinds table (design PR 10 section 3.1): which producer findings and which precision cells each of the
// fourteen kinds owns. The cross-checks pin it to the producers' own kind lists, so a kind a producer adds or renames
// shows up here instead of silently falling out of the report.
import { describe, expect, it } from "vitest";
import { DOCS_CODES } from "../src/docs/findings.js";
import { FACT_KINDS } from "../src/org/facts.js";
import { judgedKindOf, judgedKindOfName, kindRow, KINDS, type JudgedKind } from "../src/org/judged/kinds.js";
import { SURFACE_WORDING } from "../src/surface-audit/wording.js";

const stringMembers = KINDS.flatMap((row) => row.members.filter((member) => typeof member.kind === "string").map((member) => ({ row: row.kind, kind: member.kind as string })));

describe("judged kinds", () => {
  it("holds 14 kinds, 6 of them headline, asking 1,380 labels", () => {
    expect(KINDS).toHaveLength(14);
    expect(KINDS.filter((row) => row.headline).map((row) => row.kind)).toEqual([
      "endpoint-missing-in-sdk",
      "verb-or-path-differs",
      "api-version-lag",
      "generator-input-lag",
      "surface-pins-old-sdk",
      "docs-sample-wrong",
    ]);
    expect(KINDS.reduce((total, row) => total + row.labelBudget, 0)).toBe(6 * 150 + 8 * 60);
    expect(Object.isFrozen(KINDS)).toBe(true);
  });

  it("gives every string member to exactly one kind", () => {
    const seen = new Map<string, JudgedKind>();
    for (const { row, kind } of stringMembers) {
      expect(seen.get(kind), `${kind} is in ${seen.get(kind)} and ${row}`).toBeUndefined();
      seen.set(kind, row);
    }
  });

  it("maps the reader's kinds by kind alone", () => {
    expect(judgedKindOf({ tool: "fleet", kind: "missing-in-sdk" })).toBe("endpoint-missing-in-sdk");
    expect(judgedKindOf({ tool: "routes", kind: "verb-drift" })).toBe("verb-or-path-differs");
    expect(judgedKindOf({ tool: "fleet", kind: "prefix-drift" })).toBe("verb-or-path-differs");
    expect(judgedKindOf({ tool: "fleet", kind: "param-drift" })).toBe("params-differ");
    expect(judgedKindOf({ tool: "fleet", kind: "undocumented" })).toBe("sdk-calls-undocumented");
    expect(judgedKindOf({ tool: "fleet", kind: "not-judged" })).toBeUndefined();
  });

  it("keeps docs and surface-audit kinds to their own tool", () => {
    expect(judgedKindOf({ tool: "docs-check", kind: "wrong-method" })).toBe("docs-sample-wrong");
    // A PR 5 kind a docs judge keeps falls under the docs-check catch-all; the same kind from another tool does not.
    expect(judgedKindOf({ tool: "docs-check", kind: "auth-placement" })).toBe("docs-sample-wrong");
    expect(judgedKindOf({ tool: "fleet", kind: "auth-placement" })).toBeUndefined();
    expect(judgedKindOf({ tool: "docs-check", kind: "llms-dead-link" })).toBeUndefined();
    expect(judgedKindOf({ tool: "docs-check", kind: "spec-advertised-differs" })).toBeUndefined();
    expect(judgedKindOf({ tool: "audit-surface", kind: "entry-path-differs" })).toBe("mcp-tool-stale");
    expect(judgedKindOf({ tool: "fleet", kind: "entry-path-differs" })).toBeUndefined();
  });

  it("maps the check engine's request and response kinds from a sandbox run, and only for tool check", () => {
    expect(judgedKindOf({ tool: "check", kind: "wrong-method" })).toBe("verb-or-path-differs");
    expect(judgedKindOf({ tool: "check", kind: "wrong-route" })).toBe("verb-or-path-differs");
    expect(judgedKindOf({ tool: "check", kind: "param-missing" })).toBe("params-differ");
    expect(judgedKindOf({ tool: "check", kind: "body-schema" })).toBe("params-differ");
    expect(judgedKindOf({ tool: "check", kind: "response-schema" })).toBe("types-differ");
    expect(judgedKindOf({ tool: "check", kind: "auth-placement" })).toBeUndefined();
    expect(judgedKindOf({ tool: "fleet", kind: "body-schema" })).toBeUndefined();
    // RegExp members: the precision cell "wrong-method" stays a docs cell.
    expect(judgedKindOfName("wrong-method")).toBe("docs-sample-wrong");
    expect(judgedKindOfName("body-schema")).toBeUndefined();
  });

  it("names every docs-check sample kind and every surface-audit drift kind, so their precision cells map", () => {
    const docsNotSamples = new Set(["llms-dead-link", "twin-lossy", "spec-advertised-differs", "spec-schema-unsatisfiable"]);
    for (const kind of Object.keys(DOCS_CODES)) {
      expect(judgedKindOfName(kind), kind).toBe(docsNotSamples.has(kind) ? undefined : "docs-sample-wrong");
    }
    const surfaceKinds = Object.values(SURFACE_WORDING).map((template) => template.kind);
    for (const kind of surfaceKinds) {
      expect(judgedKindOfName(kind), kind).toBe(kind === "operations-without-entry" ? undefined : "mcp-tool-stale");
    }
  });

  it("gives every org fact kind a judged kind", () => {
    for (const kind of FACT_KINDS) expect(judgedKindOf({ tool: "org", kind }), kind).toBeDefined();
    expect(judgedKindOf({ tool: "org", kind: "release-lag" })).toBe("release-lag");
    expect(kindRow("release-lag").basis).toBe("fact");
  });

  it("maps a precision cell name through string members only", () => {
    expect(judgedKindOfName("missing-in-sdk")).toBe("endpoint-missing-in-sdk");
    // auth-placement reaches docs-sample-wrong only through the docs-check RegExp member, which a tool-less cell never matches.
    expect(judgedKindOfName("auth-placement")).toBeUndefined();
    expect(judgedKindOfName("stale-release")).toBeUndefined();
  });

  it("throws for a kind it does not know", () => {
    expect(kindRow("types-differ").maxSeverity).toBe("medium");
    expect(() => kindRow("not-a-kind" as JudgedKind)).toThrow(/unknown judged kind/);
  });
});
