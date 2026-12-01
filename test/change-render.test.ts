import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChangeSet, WireCause } from "../src/change/model.js";
import { renderAnnotations } from "../src/change/render/annotations.js";
import { renderNotes } from "../src/change/render/changelog.js";
import { renderMigrationNotes, type MigrationProgram } from "../src/change/render/migration.js";
import { commentMarker, renderComment } from "../src/change/render/pr-comment.js";
import { renderSarif } from "../src/change/render/sarif.js";
import { causeSentence, causeSubject, decisionLine, surfaceSentence, typedCallerSubjects, type RenderContext } from "../src/change/render/sentences.js";
import { TYPED_CALLER_NOTE, type SemverDecision } from "../src/change/model.js";
import { renderTerminal } from "../src/change/render/terminal.js";
import { BODY_LIMIT, marker } from "../src/github/upsert.js";

const DIR = join(import.meta.dirname, "fixtures/change/changeset");
const fixture = (name: string): ChangeSet => JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8")) as ChangeSet;
const context = (name: string, extra: Partial<RenderContext> = {}): RenderContext => ({ set: fixture(name), specPath: "openapi.yaml", detail: true, ...extra });
const ALL = ["acme", "no-change", "docs-only", "reduced", "pre-one", "go-major"] as const;

interface Label { cause: string; side: "request" | "response" | "operation" }
const acmeLabels = JSON.parse(readFileSync(join(DIR, "acme.labels.json"), "utf8")) as Record<string, Label>;

/** A sentence names the wrong side when it speaks of the other side of the wire and not of its own. */
function wrongDirection(sentence: string, side: Label["side"]): boolean {
  const text = sentence.toLowerCase();
  const request = /\brequests?\b/.test(text);
  const response = /\bresponses?\b|\breads?\b|\bparse\b/.test(text);
  if (side === "request") return response || !request;
  if (side === "response") return (request && !text.includes("response")) || !response;
  return request || response;
}

describe("causeSentence", () => {
  const set = fixture("acme");
  const byId = new Map(set.causes.map((cause) => [cause.id, cause]));

  it("says each of the 23 Acme changes on its own side of the wire", () => {
    expect(Object.keys(acmeLabels)).toHaveLength(23);
    const wrong = Object.entries(acmeLabels).filter(([, label]) => wrongDirection(causeSentence(byId.get(label.cause)!, set.wire), label.side));
    expect(wrong.map(([id]) => `${id}: ${causeSentence(byId.get(acmeLabels[id]!.cause)!, set.wire)}`)).toEqual([]);
  });

  it("writes none of the five wrong-direction sentences the category table wrote (regrade 4.5)", () => {
    const say = (id: string): string => causeSentence(byId.get(acmeLabels[id]!.cause)!, set.wire);
    expect(say("C08")).toBe("The response property `data/items/color` became required for the status `200`, in 4 operations: GET /v1/widgets, POST /v1/widgets, GET /v1/widgets/{id} and PATCH /v1/widgets/{id}.");
    expect(say("C03")).toMatch(/^Removed the `deleted` enum value from the `data\/items\/state` response property/);
    expect(say("C21")).toBe("POST /v1/widgets: removed the request property `size`.");
    expect(say("C07")).toMatch(/response property `data\/items\/created_at` became optional/);
    expect(say("C20")).toBe("POST /v1/widgets: added the new `yellow` enum value to the request property `color`.");
    const all = set.causes.map((cause) => causeSentence(cause, set.wire)).join("\n");
    for (const old of ["Requests without it are rejected", "Requests that send it are rejected", "Code that reads it gets nothing", "Existing requests keep working", "fails to parse the new value"]) expect(all).not.toContain(old);
  });

  it("reads only the engine text: a row's wording is the sentence", () => {
    const cause: WireCause = { id: "wc_x", rule: "anything-at-all", level: "info", direction: "none", severity: "info", args: [], rows: [0], operations: [], finding: "lsf_0000000000000000" };
    const row = { ...set.wire[0]!, operationKey: undefined, text: "a sentence the engine wrote" };
    expect(causeSentence(cause, [row])).toBe("A sentence the engine wrote.");
  });
});

describe("surfaceSentence and decisionLine", () => {
  it("uses the surface stage's sentence, or builds one from the change", () => {
    const change = fixture("go-major").surface["go:github.com/acme/acme-go"]![0]!;
    expect(surfaceSentence(change)).toBe("Go: NewWidget.Size was removed.");
    expect(surfaceSentence({ ...change, sentence: "" })).toBe("Go SDK: NewWidget.Size was removed.");
  });

  it("names the level, the versions, how it was proven and a failing gate", () => {
    expect(decisionLine(fixture("go-major").decisions["go:github.com/acme/acme-go"]!)).toBe("Go SDK (github.com/acme/acme-go) major 1.4.2 -> 2.0.0 (1 surface change; fails: the module path must be github.com/acme/acme-go/v2)");
    expect(decisionLine(fixture("pre-one").decisions["cli:acme"]!)).toBe("CLI (acme) major (below 1.0 a minor) 0.3.1 -> 0.4.0 (1 surface change)");
    expect(decisionLine(fixture("acme").decisions["ts:@acme/sdk"]!)).toBe("TypeScript SDK (@acme/sdk) major 1.4.2 -> 2.0.0 (unproven: surface ledger not built yet; needs approval)");
    expect(decisionLine(fixture("no-change").decisions["python:acme"]!)).toBe("Python SDK (acme) no release, stays 1.4.2");
  });
});

describe("renderTerminal", () => {
  it("puts the reduced-coverage banner on the first line", () => {
    const text = renderTerminal(context("reduced"));
    expect(text.split("\n")[0]).toMatch(/^REDUCED WIRE COVERAGE: /);
    expect(text.split("\n")[1]).toMatch(/^NEUTRAL: /);
    for (const name of ALL.filter((n) => n !== "reduced")) expect(renderTerminal(context(name)), name).not.toContain("REDUCED WIRE COVERAGE");
  });

  it("prints the API axis apart from, and before, the package axis", () => {
    const text = renderTerminal(context("acme"));
    const api = text.indexOf("API: breaking for clients already installed (9)");
    const packages = text.indexOf("\nPackages\n");
    expect(api).toBeGreaterThan(0);
    expect(packages).toBeGreaterThan(api);
    expect(text).toContain("affected: ts:@acme/sdk <= 1.4.2");
    expect(text).toContain("kit: major 1.4.2 -> 2.0.0");
    expect(text).not.toContain("`");
  });

  it("says No API change only for the empty set", () => {
    expect(renderTerminal(context("no-change"))).toMatch(/^SUCCESS: No API change\n/);
    expect(renderTerminal(context("docs-only"))).toMatch(/^SUCCESS: No API or signature change\. 2 generated files change/);
    for (const name of ALL.filter((n) => n !== "no-change")) expect(renderTerminal(context(name)), name).not.toMatch(/No API change/);
  });

  it("labels a probe against Lockstep's stand-in as stand-in, never observed", () => {
    const set = fixture("acme");
    const first = set.api.breaking[0]!;
    const standIn = renderTerminal({ ...context("acme"), observe: [{ cause: first, operation: "GET /v1/reports", outcome: "failed", against: "stand-in", detail: "404" }] });
    expect(standIn).toContain("[stand-in: failed]");
    expect(standIn).not.toContain("observed");
  });
});

describe("renderComment", () => {
  it("keeps the marker text, so the comment already on a pull request is found", () => {
    expect(commentMarker("openapi.yaml")).toBe("<!-- lockstep:pr-check openapi.yaml -->");
    expect(commentMarker("specs/api v2.yaml")).toBe(marker("pr-check", "specs/api v2.yaml"));
    for (const name of ALL) expect(renderComment(context(name)).startsWith("<!-- lockstep:pr-check openapi.yaml -->\n## Lockstep: API change impact\n"), name).toBe(true);
  });

  it("shows the verdict, both axes, the kit version and the approval route", () => {
    const text = renderComment(context("acme"));
    expect(text).toContain("**Failing: 9 breaking for existing clients, 3 packages need a major.**");
    expect(text).toContain("lockstep:breaking-ok");
    expect(text).toContain("### Breaking for clients already installed (9)");
    expect(text).toContain("### What changes in each package");
    expect(text).toContain("**1.4.2 to 2.0.0**");
    expect(text.indexOf("### Breaking for clients")).toBeLessThan(text.indexOf("### What changes in each package"));
    expect(text).toContain("<sub>Lockstep pr-check for `6f9db3e`.");
  });

  it("warns on reduced coverage and never claims No API change for changed files", () => {
    expect(renderComment(context("reduced"))).toContain("**Not checked: 1 API change, none breaking.**\n\n> **Reduced wire coverage.**");
    expect(renderComment(context("docs-only"))).toContain("**Passing: No API or signature change. 2 generated files change (docs or comments).**");
    expect(renderComment(context("no-change"))).toContain("**Passing: No API change.**");
  });

  it("fits GitHub's body limit by dropping detail, then rows", () => {
    const set = fixture("acme");
    const many = Array.from({ length: 1500 }, (_, n) => set.causes.map((cause) => ({ ...cause, id: `${cause.id}_${n}` }))).flat();
    const huge: RenderContext = { set: { ...set, causes: many }, specPath: "openapi.yaml", detail: true };
    const text = renderComment(huge);
    expect(text.length).toBeLessThanOrEqual(BODY_LIMIT);
    expect(text).toContain("Cut to fit GitHub's comment size limit");
    expect(text.startsWith(commentMarker("openapi.yaml"))).toBe(true);
  });
});

describe("renderAnnotations and renderSarif", () => {
  it("annotates every cause on its spec line, errors for unapproved breaks of a failing run", () => {
    const rows = renderAnnotations(context("acme"));
    expect(rows).toHaveLength(25);
    expect(rows.filter((row) => row.level === "error")).toHaveLength(9);
    const sized = rows.find((row) => row.message === "POST /v1/widgets: removed the request property size.");
    expect(sized).toMatchObject({ path: "openapi.yaml", level: "warning", rule: "request-property-removed" });
    expect(sized!.line).toBeGreaterThan(1);
  });

  it("annotates a failed release gate", () => {
    expect(renderAnnotations(context("go-major")).find((row) => row.rule === "lockstep/release-gate")).toMatchObject({ level: "error", path: "openapi.yaml", line: 1 });
  });

  it("downgrades a breaking cause to a warning when the run passes (approved)", () => {
    expect(renderAnnotations(context("pre-one")).map((row) => row.level)).toEqual(["warning"]);
  });

  it("writes SARIF 2.1.0 with one result per annotation", () => {
    const sarif = JSON.parse(renderSarif(context("acme"))) as { version: string; runs: { tool: { driver: { rules: unknown[] } }; results: { level: string; partialFingerprints: Record<string, string>; locations: unknown[] }[] }[] };
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0]!.results).toHaveLength(25);
    expect(sarif.runs[0]!.results.every((result) => result.partialFingerprints.lockstepFinding && result.locations.length === 1)).toBe(true);
    expect(new Set(sarif.runs[0]!.results.map((result) => result.level))).toEqual(new Set(["error", "warning", "note"]));
  });
});

describe("renderNotes", () => {
  it("files the Acme changes under Breaking, Features and Fixes by their own engine facts", () => {
    const notes = renderNotes(fixture("acme"));
    const breaking = notes.slice(notes.indexOf("### Breaking"), notes.indexOf("### Features"));
    const features = notes.slice(notes.indexOf("### Features"), notes.indexOf("### Fixes"));
    expect(breaking).toContain("`data/items/created_at` became optional");
    expect(features).not.toContain("became optional");
    expect(features).toContain("endpoint added");
    expect(breaking.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(9);
    expect(breaking).toContain("(TypeScript SDK, Python SDK, Go SDK)");
  });

  it("files a cause under Breaking when a package's source breaks on it, whatever its wire severity", () => {
    expect(renderNotes(fixture("go-major"))).toBe("### Breaking\n\n- POST /v1/widgets: removed the request property `size`. (Go SDK)");
  });

  it("says plainly when nothing or only generated text changed", () => {
    expect(renderNotes(fixture("no-change"))).toBe("No API change.");
    expect(renderNotes(fixture("docs-only"))).toBe("Regenerated from the API spec. No API or signature change.");
  });
});

describe("renderMigrationNotes", () => {
  const programs = JSON.parse(readFileSync(join(DIR, "go-major.witness.json"), "utf8")) as { base: MigrationProgram[]; head: MigrationProgram[] };

  it("is undefined with no witness programs", () => {
    expect(renderMigrationNotes(fixture("go-major"), { base: [], head: [] })).toBeUndefined();
    expect(renderMigrationNotes(fixture("acme"), programs)).toBeUndefined();
  });

  it("shows the failing witness line before, and the symbol gone after", () => {
    const text = renderMigrationNotes(fixture("go-major"), programs)!;
    expect(text).toBe([
      "### Go SDK (github.com/acme/acme-go)",
      "",
      "#### `NewWidget.Size`",
      "",
      "Go: NewWidget.Size was removed.",
      "",
      "Before:",
      "",
      "```go",
      "_ = acme.NewWidget{Size: acme.String(\"large\")}",
      "```",
      "",
      "After: the new kit has no line for this use; the symbol is gone.",
      "",
      "Stop setting Size; the API no longer reads it.",
    ].join("\n"));
    expect(text).not.toMatch(/^## /m);
  });
});

describe("render imports", () => {
  it("no file under src/change/render imports change/wire, surface or witness other than types", () => {
    const dir = join(import.meta.dirname, "../src/change/render");
    const offenders: string[] = [];
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".ts"))) {
      const text = readFileSync(join(dir, name), "utf8");
      for (const match of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gms)) {
        const [, , typeOnly, from] = match;
        if (/(^|\/)(wire|surface|witness)(\/|\.js$)/.test(from!) && !typeOnly) offenders.push(`${name}: ${from}`);
      }
      for (const match of text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) if (/(wire|surface|witness)/.test(match[1]!)) offenders.push(`${name}: dynamic ${match[1]}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("typed callers named from the wire rule", () => {
  const cause = { id: "wc_1", rule: "response-optional-property-removed", severity: "info", owner: { type: "c:Customer", path: ["phone"] } } as unknown as WireCause;
  const decision = (note: string): SemverDecision =>
    ({ reasons: [{ level: "major", source: "wire", refs: ["wc_1"], note }] }) as unknown as SemverDecision;

  it("names the owner type and the field of the cause behind an interim typed major", () => {
    expect(causeSubject(cause)).toBe("Customer.phone");
    expect(typedCallerSubjects(decision(`response-optional-property-removed (info): ${TYPED_CALLER_NOTE}, rule only`), [cause])).toEqual(["Customer.phone"]);
  });

  it("names nothing for a wire reason that is not about a typed caller", () => {
    expect(typedCallerSubjects(decision("response-optional-property-removed (info), rule only"), [cause])).toEqual([]);
  });
});
