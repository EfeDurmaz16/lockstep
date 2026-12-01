// CLI and MCP surface snapshots from the ClientModel and the generic surface diff over them (design-pr8 2.4,
// 3.5, 3.6; stage W1). Real specs: the Acme pairs S0 copied from bench/data/labels/wire/change-impact into
// test/fixtures/change/oasdiff/specs. The seven CLI flag labels T05 to T11 are read from the frozen bench label
// file (surface/change-impact/cli-flags.json, read-only): each pair gives exactly one flag change, naming the flag
// on the labeled command, with the labeled change kind and breaking reading.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { surfaceContractOf } from "../src/client/manifest.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { cliSnapshot, mcpSnapshot } from "../src/change/surface/from-model.js";
import { diffSurface, type DiffOptions } from "../src/change/surface/diff.js";
import { snapshotDigest } from "../src/change/surface/snapshot.js";
import { DEFAULT_POLICY, type SurfaceChange, type SurfaceSnapshot } from "../src/change/model.js";
import { indexGraph } from "../src/graph/index.js";
import { openApi } from "../src/graph/lower.js";

const SPECS = resolve("test/fixtures/change/oasdiff/specs");
const LABELS = resolve("bench/data/labels/surface/change-impact/cli-flags.json");
const CONFIG: ClientConfig = { identity: {}, mcpMode: "code", defaultNesting: "flat", readOwnerHints: false };
const OPTIONS: DiffOptions = { mode: DEFAULT_POLICY.mode, overrides: DEFAULT_POLICY.rules };

interface FlagCase { id: string; spec: string; operation: string; command: string; flag: string; change: string; member?: string; required: boolean; breaking: boolean }
const FLAG_CASES = (JSON.parse(readFileSync(LABELS, "utf8")) as { cases: FlagCase[] }).cases;

const cache = new Map<string, { cli: SurfaceSnapshot; mcp: SurfaceSnapshot }>();
function snapshots(name: string): { cli: SurfaceSnapshot; mcp: SurfaceSnapshot } {
  const hit = cache.get(name);
  if (hit) return hit;
  const { graph } = openApi(resolve(SPECS, name), { readOwnerHints: false });
  const index = indexGraph(graph);
  const model = planClient(graph, CONFIG);
  const contract = surfaceContractOf(model);
  const out = { cli: cliSnapshot(model, index, contract), mcp: mcpSnapshot(model, index, contract) };
  cache.set(name, out);
  return out;
}

/** Every name a sentence prints is a symbol name in the snapshot it is printed for. */
function namesExist(change: SurfaceChange, before: SurfaceSnapshot, after: SurfaceSnapshot): void {
  const side = change.after ? after : before;
  const symbol = change.after ?? change.before!;
  const names = new Set(side.symbols.map((s) => s.name));
  expect(names.has(symbol.name)).toBe(true);
  expect(change.sentence).toContain(symbol.name);
  if (symbol.parent) {
    const parent = side.symbols.find((s) => s.id === symbol.parent);
    expect(parent).toBeDefined();
    expect(change.sentence).toContain(parent!.name);
  }
}

describe("cliSnapshot and mcpSnapshot on the Acme spec", () => {
  it("has one command per operation, flags by cli spelling, positionals by position, enums as literals", () => {
    const { cli } = snapshots("acme-v1.yaml");
    expect(cli.package).toMatchObject({ key: "cli:acme", target: "cli", name: "acme" });
    expect(cli.basis).toBe("model");
    expect(cli.unlabeled).toBe(0);
    const byId = new Map(cli.symbols.map((s) => [s.id, s]));
    expect(byId.get("cli:widgets list")).toMatchObject({ kind: "command", name: "acme widgets list", origin: [{ operation: "GET /v1/widgets" }] });
    expect(byId.get("cli:widgets list --page-size")).toMatchObject({ kind: "flag", parent: "cli:widgets list", origin: [{ field: "query:limit" }] });
    expect(byId.get("cli:widgets list --status")?.type).toMatchObject({ t: "literal" });
    expect(byId.get("cli:users get <1>")).toMatchObject({ kind: "positional", name: "<user-id>", param: { kind: "argument", required: true, position: 0 } });
    expect(cli.symbols.map((s) => s.id)).toEqual([...cli.symbols.map((s) => s.id)].sort());
    expect(cli.digest).toBe(snapshotDigest(cli.symbols));
    expect(cli.notes.some((note) => note.includes("no PR 7 CLI section"))).toBe(true);
  });

  it("has one tool per operation and one property per field", () => {
    const { mcp } = snapshots("acme-v1.yaml");
    const byId = new Map(mcp.symbols.map((s) => [s.id, s]));
    expect(byId.get("mcp:acme_widgets_list")).toMatchObject({ kind: "tool" });
    expect(byId.get("mcp:acme_widgets_list.limit")).toMatchObject({ kind: "tool-property", param: { required: false } });
    expect(byId.get("mcp:acme_widgets_create.body.name")).toMatchObject({ kind: "tool-property", origin: [{ field: "body:name" }] });
  });

  it("gives the same digest for the same spec and a different one for a changed spec", () => {
    expect(snapshots("acme-v1.yaml").cli.digest).toBe(snapshots("acme-v1.yaml").cli.digest);
    expect(snapshots("T05.yaml").cli.digest).not.toBe(snapshots("acme-v1.yaml").cli.digest);
  });
});

describe("CLI flag labels T05 to T11 (regrade/change-impact.md 4.4)", () => {
  expect(FLAG_CASES.map((c) => c.id)).toEqual(["T05", "T06", "T07", "T08", "T09", "T10", "T11"]);
  for (const label of FLAG_CASES) {
    it(`${label.id}: ${label.command} ${label.flag} ${label.change}`, () => {
      const base = snapshots("acme-v1.yaml").cli;
      const head = snapshots(label.spec.replace(/^specs\//, "")).cli;
      const changes = diffSurface(base, head, OPTIONS);
      const flags = changes.filter((change) => change.symbolKind === "flag");
      expect(flags).toHaveLength(1);
      const [change] = flags as [SurfaceChange];
      expect(change.symbol).toBe(`cli:${label.command} ${label.flag}`);
      expect(change.change).toBe(label.change);
      expect(change.operation).toBe(label.operation);
      expect(change.compat === "breaking").toBe(label.breaking);
      expect(change.requires === "major").toBe(label.breaking);
      expect(change.sentence).toContain(label.flag);
      expect(change.sentence).toContain(`acme ${label.command}`);
      if (label.member) expect(change.sentence).toContain(label.member);
      if (change.after) expect(change.after.param?.required).toBe(label.required);
      expect(change.evidence).toBe("model");
      for (const each of changes) namesExist(each, base, head);
    });
  }

  it("a renamed path parameter keeps the positional (T03: acme users get user_1 still works)", () => {
    const changes = diffSurface(snapshots("acme-v1.yaml").cli, snapshots("T03.yaml").cli, OPTIONS);
    expect(changes).toEqual([]);
  });

  it("a renamed path parameter renames the MCP property, whose key is its name (T03)", () => {
    const changes = diffSurface(snapshots("acme-v1.yaml").mcp, snapshots("T03.yaml").mcp, OPTIONS);
    expect(changes.map((change) => [change.symbol, change.change, change.rule, change.requires])).toEqual([
      ["mcp:acme_users_get.user_id", "renamed", "mcp.property.renamed", "major"],
    ]);
    expect(changes[0]!.sentence).toBe("MCP: the property user_id of the tool acme_users_get is now id");
  });
});

describe("diffSurface over the model snapshots", () => {
  it("is deterministic: the same input gives the same output in the same order", () => {
    for (const spec of ["T05.yaml", "T08.yaml", "T10.yaml", "acme-v2.yaml"]) {
      for (const target of ["cli", "mcp"] as const) {
        const left = diffSurface(snapshots("acme-v1.yaml")[target], snapshots(spec)[target], OPTIONS);
        const right = diffSurface(snapshots("acme-v1.yaml")[target], snapshots(spec)[target], OPTIONS);
        expect(JSON.stringify(right)).toBe(JSON.stringify(left));
      }
    }
  });

  it("finds nothing between a spec and itself", () => {
    const { cli, mcp } = snapshots("acme-v1.yaml");
    expect(diffSurface(cli, cli, OPTIONS)).toEqual([]);
    expect(diffSurface(mcp, mcp, OPTIONS)).toEqual([]);
  });

  it("prints only names that exist in the snapshot a change is printed for (acme v1 to v2, both targets)", () => {
    for (const target of ["cli", "mcp"] as const) {
      const before = snapshots("acme-v1.yaml")[target];
      const after = snapshots("acme-v2.yaml")[target];
      const changes = diffSurface(before, after, OPTIONS);
      expect(changes.length).toBeGreaterThan(0);
      for (const change of changes) {
        namesExist(change, before, after);
        expect(change.rule.endsWith(".unclassified")).toBe(false);
        expect(change.finding).toMatch(/^lsf_[0-9a-f]{16}$/);
      }
    }
  });

  it("names the MCP property for a new required body field (T10)", () => {
    const changes = diffSurface(snapshots("acme-v1.yaml").mcp, snapshots("T10.yaml").mcp, OPTIONS);
    const properties = changes.filter((change) => change.symbolKind === "tool-property");
    expect(properties.map((change) => [change.symbol, change.change, change.rule])).toEqual([
      ["mcp:acme_widgets_create.body.owner_id", "added", "mcp.property.added-required"],
    ]);
    expect(properties[0]!.sentence).toBe("MCP: the tool acme_widgets_create has a new required property body.owner_id");
  });

  it("applies a policy override to a rule's level", () => {
    const options: DiffOptions = { mode: "compile", overrides: { "cli.flag.removed": { requires: "minor", reason: "flags are internal" } } };
    const [change] = diffSurface(snapshots("acme-v1.yaml").cli, snapshots("T06.yaml").cli, options).filter((c) => c.symbolKind === "flag");
    expect(change).toMatchObject({ rule: "cli.flag.removed", requires: "minor" });
  });
});
