// The generic surface ledger on hand-built snapshots (design-pr8 2.4, 3.6): relate() over every TypeRef case,
// ruleFor() over the CLI and MCP catalogs, the pairing and change kinds of diffSurface, the unclassified fallback,
// policy overrides, and confirm() over hand-built WitnessRun values (S1 core calls it once witnesses exist).
import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, type PackageRef, type SurfaceChange, type SurfaceSymbol, type TypeRef, type WitnessRun } from "../src/change/model.js";
import { changesFromApidiff, confirm, diffSurface, type DiffOptions } from "../src/change/surface/diff.js";
import { RULES, ruleById, ruleFor, ruleTarget } from "../src/change/surface/rules/index.js";
import { snapshotOf, symbolId } from "../src/change/surface/snapshot.js";
import { relate, typeLabel, typeText } from "../src/change/surface/typeref.js";
import type { OperationKey } from "../src/match/key.js";

const OPTIONS: DiffOptions = { mode: DEFAULT_POLICY.mode, overrides: DEFAULT_POLICY.rules };
const none = () => undefined;
const prim = (name: "string" | "number" | "integer" | "boolean" | "any" | "unknown"): TypeRef => ({ t: "prim", name });
const lit = (values: string[], open = false): TypeRef => ({ t: "literal", values, open });

describe("symbolId", () => {
  it("spells ids the way design-pr8 2.3 writes them", () => {
    expect(symbolId("ts", { owner: "client.widgets", member: "list" })).toBe("ts:client.widgets.list");
    expect(symbolId("ts", { owner: "client.widgets.list", param: "region" })).toBe("ts:client.widgets.list(region)");
    expect(symbolId("ts", { owner: "WidgetStatus", literal: "archived" })).toBe("ts:WidgetStatus=archived");
    expect(symbolId("python", { owner: "Acme.widgets.list", param: "region" })).toBe("python:Acme.widgets.list(region)");
    expect(symbolId("cli", { owner: "widgets list", param: "--region" })).toBe("cli:widgets list --region");
    expect(symbolId("mcp", { owner: "widgets_list", param: "region" })).toBe("mcp:widgets_list.region");
  });
});

describe("relate", () => {
  const cases: Array<[string, TypeRef, TypeRef, ReturnType<typeof relate>]> = [
    ["same prim", prim("string"), prim("string"), "same"],
    ["prim changed", prim("integer"), prim("string"), "changed"],
    ["optional widens", prim("string"), { t: "optional", of: prim("string") }, "widened"],
    ["optional dropped narrows", { t: "optional", of: prim("string") }, prim("string"), "narrowed"],
    ["nullable widens", prim("string"), { t: "nullable", of: prim("string") }, "widened"],
    ["nullable dropped narrows", { t: "nullable", of: prim("string") }, prim("string"), "narrowed"],
    ["nullable of another type", prim("string"), { t: "nullable", of: prim("integer") }, "changed"],
    ["literal gains", lit(["a"]), lit(["a", "b"]), "widened"],
    ["literal loses", lit(["a", "b"]), lit(["a"]), "narrowed"],
    ["literal swaps", lit(["a"]), lit(["b"]), "changed"],
    ["literal opens", lit(["a"]), lit(["a"], true), "widened"],
    ["literal to its prim", lit(["a"]), prim("string"), "widened"],
    ["prim to literal", prim("string"), lit(["a"]), "narrowed"],
    ["literal to another prim", lit(["a"]), prim("integer"), "changed"],
    ["union gains", { t: "union", of: [prim("string")], open: false }, { t: "union", of: [prim("string"), prim("integer")], open: false }, "widened"],
    ["union loses", { t: "union", of: [prim("string"), prim("integer")], open: false }, { t: "union", of: [prim("string")], open: false }, "narrowed"],
    ["member to union", prim("string"), { t: "union", of: [prim("string"), prim("integer")], open: false }, "widened"],
    ["union to member", { t: "union", of: [prim("string"), prim("integer")], open: false }, prim("string"), "narrowed"],
    ["pointer against value", prim("string"), { t: "pointer", of: prim("string") }, "changed"],
    ["value against pointer", { t: "pointer", of: prim("string") }, prim("string"), "changed"],
    ["pointer of same", { t: "pointer", of: prim("string") }, { t: "pointer", of: prim("string") }, "same"],
    ["array of widened", { t: "array", of: lit(["a"]) }, { t: "array", of: lit(["a", "b"]) }, "widened"],
    ["map of changed", { t: "map", of: prim("string") }, { t: "map", of: prim("integer") }, "changed"],
    ["tuple same", { t: "tuple", of: [prim("string")] }, { t: "tuple", of: [prim("string")] }, "same"],
    ["tuple length", { t: "tuple", of: [prim("string")] }, { t: "tuple", of: [prim("string"), prim("string")] }, "changed"],
    ["any widens", prim("string"), prim("any"), "widened"],
    ["unknown narrowed to string", prim("unknown"), prim("string"), "narrowed"],
    ["named same ref", { t: "named", ref: "c:Widget" }, { t: "named", ref: "c:Widget" }, "same"],
    ["named other ref", { t: "named", ref: "c:Widget" }, { t: "named", ref: "c:Gadget" }, "changed"],
    ["opaque same text", { t: "opaque", text: "Foo<T>" }, { t: "opaque", text: "Foo<T>" }, "same"],
    ["opaque other text", { t: "opaque", text: "Foo<T>" }, { t: "opaque", text: "Foo<U>" }, "changed"],
    ["opaque against prim", { t: "opaque", text: "string" }, prim("string"), "changed"],
  ];
  for (const [name, before, after, expected] of cases) {
    it(name, () => expect(relate(before, after, none)).toBe(expected));
  }

  it("treats two refs as one type when one is an alias of the other", () => {
    const alias: SurfaceSymbol = { id: "ts:Gadget", name: "Gadget", kind: "type", variance: "out", origin: [], aliasOf: "ts:Widget" };
    const target: SurfaceSymbol = { id: "ts:Widget", name: "Widget", kind: "type", variance: "out", origin: [] };
    const resolve = (ref: string) => (ref === "ts:Gadget" ? alias : ref === "ts:Widget" ? target : undefined);
    expect(relate({ t: "named", ref: "ts:Widget" }, { t: "named", ref: "ts:Gadget" }, resolve)).toBe("same");
  });

  it("prints a named ref by its last word", () => {
    expect(typeText({ t: "union", of: [{ t: "named", ref: "c:Bank" }], open: false })).toBe("c:Bank");
    expect(typeLabel({ t: "union", of: [{ t: "named", ref: "c:Bank" }], open: false })).toBe("Bank");
    expect(typeLabel({ t: "array", of: { t: "named", ref: "i:c:NewWidget/p.color" } })).toBe("color[]");
  });
});

describe("rule catalogs", () => {
  it("ruleFor finds every row of the cli and mcp catalogs", () => {
    for (const target of ["cli", "mcp"] as const) {
      expect(RULES[target].length).toBeGreaterThan(0);
      for (const rule of RULES[target]) {
        const kinds = typeof rule.symbolKind === "string" ? [rule.symbolKind] : rule.symbolKind;
        for (const symbolKind of kinds) {
          const found = ruleFor(target, {
            symbolKind,
            change: rule.change,
            variance: rule.variance ?? "in",
            ...(rule.paramKind ? { paramKind: rule.paramKind } : {}),
            ...(rule.required !== undefined ? { required: rule.required } : {}),
          });
          expect(found?.id).toBe(rule.id);
        }
        expect(rule.id.startsWith(`${ruleTarget(target)}.`)).toBe(true);
        expect(rule.reference.length).toBeGreaterThan(0);
        expect(ruleById(rule.id)).toBe(rule);
      }
    }
  });

  it("has unique ids and empty language catalogs until the lanes land", () => {
    const ids = Object.values(RULES).flatMap((rules) => rules.map((rule) => rule.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(RULES.ts).toEqual([]);
    expect(RULES.python).toEqual([]);
    expect(RULES.go).toEqual([]);
    expect(ruleTarget("python")).toBe("py");
  });
});

/* Hand-built snapshots. */
const OP = "GET /v1/widgets" as OperationKey;
const CLI_PKG: PackageRef = { key: "cli:acme", target: "cli", name: "acme", version: "1.0.0" };
const TS_PKG: PackageRef = { key: "ts:@acme/sdk", target: "ts", name: "@acme/sdk", version: "1.0.0" };

function command(owner: string, operation: OperationKey = OP): SurfaceSymbol {
  return { id: symbolId("cli", { owner }), name: `acme ${owner}`, kind: "command", variance: "in", origin: [{ operation }] };
}
function flag(owner: string, name: string, field: string, extra: Partial<SurfaceSymbol> = {}, operation: OperationKey = OP): SurfaceSymbol {
  return {
    id: symbolId("cli", { owner, param: `--${name}` }),
    name: `--${name}`,
    kind: "flag",
    parent: symbolId("cli", { owner }),
    type: prim("string"),
    param: { kind: "flag", required: false },
    variance: "in",
    origin: [{ operation, field }],
    ...extra,
  };
}

describe("diffSurface pairing and change kinds", () => {
  it("pairs a renamed command and compares its flags under the old id", () => {
    const before = snapshotOf(CLI_PKG, "model", [command("widgets list"), flag("widgets list", "q", "query:q")]);
    const after = snapshotOf(CLI_PKG, "model", [command("widgets ls"), flag("widgets ls", "q", "query:q", { param: { kind: "flag", required: true } })]);
    const changes = diffSurface(before, after, OPTIONS);
    expect(changes.map((c) => [c.symbol, c.change, c.rule])).toEqual([
      ["cli:widgets list", "renamed", "cli.command.renamed"],
      ["cli:widgets list --q", "now-required", "cli.flag.became-required"],
    ]);
    expect(changes[0]!.sentence).toBe("CLI: acme widgets list is now acme widgets ls");
  });

  it("does not repeat the children of a removed or an added command", () => {
    const before = snapshotOf(CLI_PKG, "model", [command("widgets list"), flag("widgets list", "q", "query:q")]);
    const after = snapshotOf(CLI_PKG, "model", [command("gadgets list", "GET /v1/gadgets" as OperationKey), flag("gadgets list", "q", "query:q", {}, "GET /v1/gadgets" as OperationKey)]);
    const changes = diffSurface(before, after, OPTIONS);
    expect(changes.map((c) => [c.symbol, c.change])).toEqual([
      ["cli:gadgets list", "added"],
      ["cli:widgets list", "removed"],
    ]);
  });

  it("calls a moved endpoint origin-changed, but not a renamed path hole", () => {
    const moved = snapshotOf(CLI_PKG, "model", [command("widgets list", "GET /v2/widgets" as OperationKey)]);
    const holes = snapshotOf(CLI_PKG, "model", [command("users get", "GET /v1/users/{user_id}" as OperationKey)]);
    const renamedHole = snapshotOf(CLI_PKG, "model", [command("users get", "GET /v1/users/{id}" as OperationKey)]);
    expect(diffSurface(snapshotOf(CLI_PKG, "model", [command("widgets list")]), moved, OPTIONS).map((c) => c.rule)).toEqual(["cli.command.origin-changed"]);
    expect(diffSurface(holes, renamedHole, OPTIONS)).toEqual([]);
  });

  it("emits one change per enum member and names it", () => {
    const before = snapshotOf(CLI_PKG, "model", [command("widgets list"), flag("widgets list", "status", "query:status", { type: { t: "array", of: lit(["a", "b"]) } })]);
    const after = snapshotOf(CLI_PKG, "model", [command("widgets list"), flag("widgets list", "status", "query:status", { type: { t: "array", of: lit(["a", "c"]) } })]);
    const changes = diffSurface(before, after, OPTIONS);
    expect(changes.map((c) => [c.change, c.requires])).toEqual([
      ["member-added", "minor"],
      ["member-removed", "major"],
    ]);
    expect(changes[0]!.sentence).toContain("value c");
    expect(changes[1]!.sentence).toContain("value b");
    expect(new Set(changes.map((c) => c.finding)).size).toBe(2);
  });

  it("emits position-changed, kind-changed and deprecated", () => {
    const param = (position: number, kind: "positional" | "keyword", deprecated = false): SurfaceSymbol => ({
      id: "ts:client.widgets.get(id)", name: "id", kind: "param", parent: "ts:client.widgets.get", type: prim("string"),
      param: { kind, required: true, position }, variance: "in", origin: [{ operation: OP, field: "path:id" }], ...(deprecated ? { deprecated } : {}),
    });
    const method: SurfaceSymbol = { id: "ts:client.widgets.get", name: "client.widgets.get", kind: "method", variance: "in", origin: [{ operation: OP }] };
    const base = snapshotOf(TS_PKG, "compiled", [method, param(0, "positional")]);
    expect(diffSurface(base, snapshotOf(TS_PKG, "compiled", [method, param(1, "positional")]), OPTIONS).map((c) => c.change)).toEqual(["position-changed"]);
    expect(diffSurface(base, snapshotOf(TS_PKG, "compiled", [method, param(0, "keyword")]), OPTIONS).map((c) => c.change)).toEqual(["kind-changed"]);
    expect(diffSurface(base, snapshotOf(TS_PKG, "compiled", [method, param(0, "positional", true)]), OPTIONS).map((c) => c.change)).toEqual(["deprecated"]);
  });

  it("falls back to <target>.unclassified on a target with no catalog: major, rule-only", () => {
    const method = (name: string): SurfaceSymbol => ({ id: `ts:client.widgets.${name}`, name: `client.widgets.${name}`, kind: "method", variance: "in", origin: [{ operation: OP }] });
    const changes = diffSurface(snapshotOf(TS_PKG, "compiled", [method("list")]), snapshotOf(TS_PKG, "compiled", [method("all")]), OPTIONS);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ symbol: "ts:client.widgets.list", change: "renamed", rule: "ts.unclassified", requires: "major", evidence: "rule-only", operation: OP });
    expect(changes[0]!.sentence.startsWith("TypeScript: ")).toBe(true);
  });

  it("refuses two different targets", () => {
    expect(() => diffSurface(snapshotOf(CLI_PKG, "model", []), snapshotOf(TS_PKG, "compiled", []), OPTIONS)).toThrow(/not the same target/);
  });

  it("leaves the Go apidiff lane unbuilt", () => {
    const empty = snapshotOf({ key: "go:x", target: "go", name: "x", version: "1.0.0" }, "compiled", []);
    expect(() => changesFromApidiff({ incompatible: [], compatible: [] }, empty, empty, OPTIONS)).toThrow(/go lane not built/);
  });
});

describe("confirm", () => {
  const method = (name: string): SurfaceSymbol => ({ id: `ts:client.widgets.${name}`, name: `client.widgets.${name}`, kind: "method", variance: "in", origin: [{ operation: OP }] });
  const base = snapshotOf(TS_PKG, "compiled", [method("list"), method("get")]);
  const head = snapshotOf(TS_PKG, "compiled", [method("get")]);
  const changes = diffSurface(base, head, OPTIONS);
  const run = (failures: WitnessRun["failures"], extra: Partial<WitnessRun> = {}): WitnessRun => ({
    target: "ts", package: TS_PKG.key, ran: true, invalid: [], failures, lines: 4, ms: 10, toolchain: "tsc 5", ...extra,
  });

  it("confirms an unclassified change whose witness line fails", () => {
    const [out] = confirm(changes, run([{ id: "w0001", symbols: ["ts:client.widgets.list"], line: 3, message: "Property 'list' does not exist", code: "client.widgets.list();" }]), base);
    expect(out).toMatchObject({ evidence: "witness-confirmed", requires: "major" });
    expect(out!.witness).toEqual([{ id: "w0001", line: 3, message: "Property 'list' does not exist", code: "client.widgets.list();" }]);
  });

  it("refutes it to the rule's unconfirmed level when no line fails", () => {
    const [out] = confirm(changes, run([]), base);
    expect(out).toMatchObject({ evidence: "witness-refuted", requires: "patch" });
  });

  it("marks it witness-unavailable and keeps the level when the witness did not run", () => {
    const [out] = confirm(changes, run([], { ran: false, skipped: "node not found" }), base);
    expect(out).toMatchObject({ evidence: "witness-unavailable", requires: "major" });
  });

  it("ignores lines that failed on the base kit", () => {
    const [out] = confirm(changes, run([{ id: "w0001", symbols: ["ts:client.widgets.list"], line: 3, message: "m", code: "c" }], { invalid: ["w0001"] }), base);
    expect(out!.evidence).toBe("witness-refuted");
  });

  it("adds one ts.witness.unexplained change per failing line no change accounts for", () => {
    const out = confirm(changes, run([{ id: "w0002", symbols: ["ts:client.widgets.get"], line: 4, message: "Expected 1 arguments", code: "client.widgets.get();" }]), base);
    const extra = out.find((change) => change.rule === "ts.witness.unexplained");
    expect(extra).toMatchObject({ symbol: "ts:client.widgets.get", requires: "major", compat: "breaking", evidence: "witness-confirmed", operation: OP });
    expect(extra!.sentence).toContain("client.widgets.get();");
    expect(out).toHaveLength(2);
  });

  it("accounts a failure on a method to the change on its new required param", () => {
    const param: SurfaceSymbol = { id: "ts:client.widgets.get(region)", name: "region", kind: "param", parent: "ts:client.widgets.get", type: prim("string"),
      param: { kind: "options-member", required: true }, variance: "in", origin: [{ operation: OP, field: "query:region" }] };
    const withParam = snapshotOf(TS_PKG, "compiled", [method("get"), param]);
    const added = diffSurface(snapshotOf(TS_PKG, "compiled", [method("get")]), withParam, OPTIONS);
    const out = confirm(added, run([{ id: "w0003", symbols: ["ts:client.widgets.get"], line: 5, message: "missing region", code: "client.widgets.get({});" }]), withParam);
    expect(out.map((change: SurfaceChange) => [change.symbol, change.evidence])).toEqual([["ts:client.widgets.get(region)", "witness-confirmed"]]);
  });

  it("leaves changes of other packages and confirm-none rules alone", () => {
    const cli = diffSurface(snapshotOf(CLI_PKG, "model", [command("widgets list")]), snapshotOf(CLI_PKG, "model", []), OPTIONS);
    expect(confirm(cli, run([]), base)).toEqual(cli);
  });
});
