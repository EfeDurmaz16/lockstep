// buildChangeSet on real specs (design-pr8 3.1, stage W1-flip). The wire engine is the pinned oasdiff's own
// output, replayed by test/helpers/oasdiff-stub.mjs through runtime.spawn (a real child process) for the exact
// spec bytes it recorded; the native engine runs on the graph. Specs: the Acme pair and its 40 planted singles
// (test/fixtures/change/oasdiff/specs, the same bytes as bench/data/labels/wire/change-impact/specs).
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildChangeSet, changeSetJson, diffKitFiles, ownerOfFile, parseChangeSet, type ChangeInput } from "../src/change/changeset.js";
import { DEFAULT_POLICY, type ChangeSet } from "../src/change/model.js";
import { causeSentence } from "../src/change/render/sentences.js";
import { treeOfFiles } from "../src/change/surface/index.js";
import { inputsOf } from "../src/kit/inputs.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { specView, viewKit } from "./helpers/kit-gen.js";

const SPECS = resolve("test/fixtures/change/oasdiff/specs");
const STUB = resolve("test/helpers/oasdiff-stub.mjs");
const SINGLES = readdirSync(SPECS).filter((name) => /^T\d+[ab]?\.yaml$/.test(name)).map((name) => name.replace(/\.yaml$/, "")).sort();

function runtimeOf(env: Record<string, string> = { LOCKSTEP_OASDIFF: STUB }): RuntimeContext {
  const root = mkdtempSync(join(tmpdir(), "lockstep-changeset-"));
  return createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env }, cacheDir: join(root, "cache"), now: () => new Date("2026-12-01T00:00:00Z") });
}

function sideOf(name: string): ChangeInput["base"] {
  const input = join(SPECS, name);
  return inputsOf({}, { cwd: SPECS, project: null, specOverride: input, specText: readFileSync(input, "utf8") });
}

function pair(base: string, head: string, extra: Partial<ChangeInput> = {}): ChangeInput {
  return { base: sideOf(base), head: sideOf(head), policy: DEFAULT_POLICY, labels: { base, head }, ...extra };
}

const pinned = runtimeOf();
const memo = new Map<string, Promise<ChangeSet>>();
function acme(): Promise<ChangeSet> {
  const hit = memo.get("acme");
  if (hit) return hit;
  const built = buildChangeSet(pair("acme-v1.yaml", "acme-v2.yaml"), pinned);
  memo.set("acme", built);
  return built;
}

describe("buildChangeSet on the Acme pair, pinned engine", () => {
  it("takes the wire ledger from oasdiff, groups it into causes, and gives every cause and change one kernel finding", async () => {
    const set = await acme();
    expect(set.engine).toMatchObject({ name: "oasdiff", version: "1.38.0", from: "env" });
    expect(set.wire.filter((row) => row.source === "oasdiff")).toHaveLength(61);
    expect(set.causes.length).toBeGreaterThan(30);
    expect(set.causes.reduce((sum, cause) => sum + cause.rows.length, 0)).toBe(set.wire.length);
    const surfaceCount = Object.values(set.surface).reduce((sum, list) => sum + list.length, 0);
    expect(set.findings).toHaveLength(set.causes.length + surfaceCount);
    const prints = new Set(set.findings.map((finding) => finding.fingerprint));
    for (const cause of set.causes) expect(prints.has(cause.finding)).toBe(true);
    expect(set.verdict).toMatchObject({ conclusion: "failure", noChange: false, reducedCoverage: false });
    expect(set.api.breaking.length).toBeGreaterThan(0);
  });

  it("decides the SDK packages from the wire axis alone, marked unproven, and the CLI and MCP from their ledgers", async () => {
    const set = await acme();
    const decisions = Object.values(set.decisions);
    expect(decisions.map((decision) => decision.package.target).sort()).toEqual(["cli", "go", "mcp", "python", "ts"]);
    for (const decision of decisions) {
      if (["ts", "python", "go"].includes(decision.package.target)) {
        expect(decision.unproven).toBe("surface ledger not built yet");
        expect(set.witness[decision.package.key]).toMatchObject({ ran: false });
      } else {
        expect(decision.unproven).toBeUndefined();
        expect(set.snapshots[decision.package.key]).toMatchObject({ basis: "model" });
      }
    }
    const cli = Object.entries(set.surface).find(([key]) => key.startsWith("cli:"))![1];
    expect(cli.length).toBeGreaterThan(0);
    // Generated files are not compared when the ledgers already show a change and --files was not asked.
    expect(Object.values(set.files).every((list) => list.length === 0)).toBe(true);
    expect(set.notes.join("\n")).toContain("pass --files");
  });

  it("says every cause in the engine's own words, on its own side of the wire (0 of 23 Acme changes wrong)", async () => {
    const set = await acme();
    interface Label { cause: string; side: "request" | "response" | "operation" }
    const labels = JSON.parse(readFileSync(resolve("test/fixtures/change/changeset/acme.labels.json"), "utf8")) as Record<string, Label>;
    const fixture = JSON.parse(readFileSync(resolve("test/fixtures/change/changeset/acme.json"), "utf8")) as ChangeSet;
    const byId = new Map(fixture.causes.map((cause) => [cause.id, cause]));
    const wrong: string[] = [];
    let matched = 0;
    for (const [id, label] of Object.entries(labels)) {
      const planted = byId.get(label.cause)!;
      const text = fixture.wire[planted.rows[0]!]!.text;
      const row = set.wire.findIndex((candidate) => candidate.text === text);
      if (row < 0) continue;
      matched += 1;
      const cause = set.causes.find((candidate) => candidate.rows.includes(row))!;
      const sentence = causeSentence(cause, set.wire).toLowerCase();
      const request = /\brequests?\b/.test(sentence);
      const response = /\bresponses?\b/.test(sentence);
      const off = label.side === "request" ? response || !request : label.side === "response" ? (request && !response) || !response : request || response;
      if (off) wrong.push(`${id}: ${sentence}`);
    }
    console.log(`acme: ${matched} of ${Object.keys(labels).length} labeled changes found by their engine text; ${wrong.length} on the wrong side`);
    expect(matched).toBeGreaterThanOrEqual(20);
    expect(wrong).toEqual([]);
    const all = set.causes.map((cause) => causeSentence(cause, set.wire)).join("\n");
    for (const old of ["Requests without it are rejected", "Requests that send it are rejected", "Code that reads it gets nothing", "Existing requests keep working", "fails to parse the new value"]) expect(all).not.toContain(old);
  });

  it("writes JSON with sorted keys, two spaces and a final newline, and reads it back", async () => {
    const set = await acme();
    const text = changeSetJson(set);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.split("\n")[1]).toMatch(/^ {2}"api": /);
    expect(changeSetJson(parseChangeSet(text))).toBe(text);
    expect(() => parseChangeSet(JSON.stringify({ ...set, format: "lockstep.changeset/0" }))).toThrow(/format/);
    expect(() => parseChangeSet("[]")).toThrow(/not an object/);
  });
});

describe("No API change", () => {
  it("is said only when the wire, every surface ledger and every generated file agree, after generating both kits", async () => {
    // The stub holds no recording of a spec against itself; the native engine is asked for by name.
    const set = await buildChangeSet(pair("acme-v1.yaml", "acme-v1.yaml"), pinned, { engine: "native" });
    expect(set.causes).toEqual([]);
    expect(set.verdict).toMatchObject({ conclusion: "success", title: "No API change", noChange: true });
    expect(set.notes.join("\n")).not.toContain("pass --files");
  }, 60_000);
});

// Ported from the deleted test/impact.test.ts (omitted operations): an operation the legacy model could not hold
// (a 2XX range as its only success response) was listed as omitted, and its removal was breaking. The wire ledger
// reads the spec itself, so the change is a cause like any other, from the pinned engine's recording.
describe("an operation the model leaves out", () => {
  it("still reports its removal as a break and its change, with full coverage", async () => {
    const own = resolve("test/fixtures/change/oasdiff-pin/pairs");
    const side = (name: string): ChangeInput["base"] => inputsOf({}, { cwd: own, project: null, specOverride: join(own, name), specText: readFileSync(join(own, name), "utf8") });
    const set = await buildChangeSet({ base: side("unmodeled.base.yaml"), head: side("unmodeled.head.yaml"), policy: DEFAULT_POLICY }, pinned);
    expect(set.engine.name).toBe("oasdiff");
    expect(set.causes.find((cause) => cause.rule === "api-removed-without-deprecation")).toMatchObject({ severity: "high" });
    expect(set.causes.map((cause) => cause.rule)).toContain("request-body-added-optional");
    expect(set.verdict).toMatchObject({ conclusion: "failure", noChange: false, reducedCoverage: false });
  }, 60_000);
});

describe("the 40 planted singles", () => {
  it("detects at least 39 with the pinned engine and never says No API change", async () => {
    const missed: string[] = [];
    const noChange: string[] = [];
    for (const id of SINGLES) {
      const set = await buildChangeSet(pair("acme-v1.yaml", `${id}.yaml`), pinned);
      const count = set.wire.length + Object.values(set.surface).reduce((sum, list) => sum + list.length, 0);
      if (count === 0) missed.push(id);
      if (set.verdict.noChange) noChange.push(id);
    }
    console.log(`singles, pinned engine: ${SINGLES.length - missed.length} of ${SINGLES.length} detected; missed ${missed.join(", ") || "none"}; No API change on ${noChange.length}`);
    expect(SINGLES).toHaveLength(40);
    expect(SINGLES.length - missed.length).toBeGreaterThanOrEqual(39);
    expect(noChange).toEqual([]);
  }, 300_000);

  it("prints the count with --engine native (the ratchet's first value; no gate)", async () => {
    const native = runtimeOf({});
    const missed: string[] = [];
    let reduced = 0;
    for (const id of SINGLES) {
      const set = await buildChangeSet(pair("acme-v1.yaml", `${id}.yaml`), native, { engine: "native" });
      if (set.wire.length + Object.values(set.surface).reduce((sum, list) => sum + list.length, 0) === 0) missed.push(id);
      if (set.verdict.reducedCoverage) reduced += 1;
    }
    console.log(`singles, --engine native: ${SINGLES.length - missed.length} of ${SINGLES.length} detected; missed ${missed.join(", ") || "none"}`);
    // --engine native is a choice, not a fallback: no banner, no exit 3.
    expect(reduced).toBe(0);
  }, 300_000);

  it("names the flag on the labeled command for each of the 7 CLI flag cases (T05 to T11)", async () => {
    interface FlagCase { id: string; command: string; flag: string; change: string }
    const cases = (JSON.parse(readFileSync(resolve("bench/data/labels/surface/change-impact/cli-flags.json"), "utf8")) as { cases: FlagCase[] }).cases;
    const named: string[] = [];
    for (const row of cases) {
      const set = await buildChangeSet(pair("acme-v1.yaml", `${row.id}.yaml`, { targets: ["cli"] }), pinned);
      const changes = Object.values(set.surface).flat();
      const hit = changes.find((change) => change.symbolKind === "flag" && (change.before ?? change.after)?.name === row.flag && change.symbol.includes(row.command.replace(/^acme /, "")));
      if (hit && hit.sentence.includes(row.flag)) named.push(row.id);
    }
    expect(cases).toHaveLength(7);
    expect(named.sort()).toEqual(cases.map((row) => row.id).sort());
  }, 120_000);
});

describe("file deltas", () => {
  it("assigns each generated file to its package and counts added and removed lines", () => {
    expect(["sdk/resources/widgets.ts", "go/widgets.go", "src/acme/widgets.py", "bin/acme.mjs", "bin/acme-mcp.mjs", "README.md", "graph.ndjson"].map(ownerOfFile)).toEqual(["ts", "go", "python", "cli", "mcp", "docs", "release"]);
    const rows = diffKitFiles(treeOfFiles({ "a.ts": "x\ny\n", "gone.md": "z" }), treeOfFiles({ "a.ts": "x\nw\n", "new.go": "q" }));
    expect(rows).toEqual([
      { path: "a.ts", status: "changed", added: 1, removed: 1, owner: "release" },
      { path: "gone.md", status: "removed", added: 1, removed: 1, owner: "release" },
      { path: "new.go", status: "added", added: 1, removed: 1, owner: "release" },
    ]);
  });

  // Ported from the deleted test/github-bump.test.ts (PR 7): ownerOfFile is where surfaceOfFile went.
  it("files the CLI and MCP server under agent/ as code, so a change there releases the kit", () => {
    const harbor = resolve("examples/harbor/openapi.yaml");
    const files = Object.keys(viewKit(specView(harbor, readFileSync(harbor, "utf8"))).files);
    expect(ownerOfFile("agent/cli.ts")).toBe("cli");
    expect(ownerOfFile("cli-surface.json")).toBe("cli");
    expect(ownerOfFile("agent/mcp-server.ts")).toBe("mcp");
    expect(ownerOfFile("mcp/tools.snapshot.json")).toBe("mcp");
    // Every file the kit writes under agent/ or mcp/ counts as CLI or MCP code, never as a release file.
    const agentFiles = files.filter((file) => file.startsWith("agent/") || file.startsWith("mcp/"));
    expect(agentFiles.length).toBeGreaterThan(10);
    expect(agentFiles.filter((file) => ownerOfFile(file) === "release")).toEqual([]);
  });

  it("lists the files per package when asked (diff --files)", async () => {
    const set = await buildChangeSet(pair("acme-v1.yaml", "T05.yaml", { files: true }), pinned);
    const keys = Object.entries(set.files).filter(([, rows]) => rows.length).map(([key]) => key.split(":")[0]);
    expect(keys).toEqual(expect.arrayContaining(["ts", "python", "go", "cli"]));
    expect(set.decisions[Object.keys(set.decisions).find((key) => key.startsWith("cli:"))! as keyof typeof set.decisions]!.required).not.toBe("none");
  }, 60_000);
});
