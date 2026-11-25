// Lock format 1 to format 2 (design-pr3 4.17, M2.1): over every v1 lock in test/fixtures/lock-v1, the
// migrated lock keeps every v1 unit's docs, polish fields and js and py aliases through formatLock and
// parseLock; go, cli, mcp and docs are filled; the notes say what happened. The graph is the kit's
// stored spec copy, read through openApi as the product path reads it; the config comes from the kit's
// own lockstep.yaml. No HTTP: this is a file format.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { clientConfigOf, planClient } from "../src/client/plan.js";
import { TARGETS } from "../src/client/targets/registry.js";
import { contractDigest } from "../src/graph/hash.js";
import { openApi } from "../src/graph/lower.js";
import type { OperationNode } from "../src/graph/types.js";
import { parseLockfileV1, type LockfileV1, type LockUnitV1 } from "../src/lock/v1-types.js";
import { formatLock, LockFormatError, migrateLockV1, parseLock, readLockFile, type LockUnitV2, type LockV2 } from "../src/lock/v2.js";
import { loadProjectFile } from "../src/project.js";

const ROOT = resolve("test/fixtures/lock-v1");
const INDEX = JSON.parse(readFileSync(join(ROOT, "index.json"), "utf8")) as { kits: Record<string, { units: number; operationUnits: number; polishedUnits: number }> };
const KITS = Object.keys(INDEX.kits).sort();

function migrated(id: string): { v1: LockfileV1; lock: LockV2; notes: string[]; nodes: OperationNode[]; text: string } {
  const dir = join(ROOT, id);
  const project = loadProjectFile(join(dir, "lockstep.yaml"));
  const v1 = parseLockfileV1(JSON.parse(readFileSync(join(dir, "lockstep.lock"), "utf8")));
  const { graph } = openApi(join(dir, "openapi.yaml"), { ...(project.overlay ? { overlay: project.overlay } : {}) });
  const { lock, notes } = migrateLockV1(v1, graph, clientConfigOf(project));
  const text = formatLock(lock);
  return { v1, lock: parseLock(JSON.parse(text)), notes, nodes: [...graph.operations.values()], text };
}

/** The v2 unit a v1 operation unit became: the one whose route is the v1 method and path (plus "#id" for twins). */
function operationUnitFor(lock: LockV2, unit: LockUnitV1): LockUnitV2 | undefined {
  const wire = `${unit.httpMethod} ${unit.path}`;
  const candidates = Object.values(lock.units).filter((candidate) => candidate.kind === "operation" && (candidate.route === wire || candidate.route?.startsWith(`${wire}#`)));
  if (candidates.length === 1) return candidates[0];
  const id = unit.key.slice(`op:${wire} `.length);
  return candidates.find((candidate) => candidate.key === `op:id:${id}` || candidate.route === `${wire}#${id}`);
}

describe("migrateLockV1 over every v1 lock fixture", () => {
  it("covers every kit index.json lists", () => {
    expect(KITS.length).toBe(10);
  });

  it.each(KITS)("%s keeps every v1 unit's docs, polish fields and aliases through formatLock", (id) => {
    const { v1, lock } = migrated(id);
    const entry = INDEX.kits[id]!;
    expect(Object.keys(v1.units).length).toBe(entry.units);
    let polished = 0;
    for (const [v1Key, unit] of Object.entries(v1.units)) {
      const found = unit.kind === "operation" ? operationUnitFor(lock, unit) : lock.units[`type:c:${v1Key.slice("type:".length)}`];
      expect(found, v1Key).toBeDefined();
      expect(found!.docs, v1Key).toEqual(unit.docs);
      expect([found!.polishVersion, found!.modelId, found!.promptHash], v1Key).toEqual([unit.polishVersion, unit.modelId, unit.promptHash]);
      if (unit.polishVersion) polished += 1;
      if (unit.kind !== "operation") continue;
      if (unit.alias?.js) expect(found!.symbols.ts?.name, v1Key).toBe(unit.alias.js);
      if (unit.alias?.py) expect(found!.symbols.python?.name, v1Key).toBe(unit.alias.py);
    }
    expect(polished).toBe(entry.polishedUnits);
    expect([lock.polishVersion, lock.modelId, lock.promptHash]).toEqual([v1.polishVersion, v1.modelId, v1.promptHash]);
  });

  it.each(KITS)("%s pins all six targets on every operation", (id) => {
    const { lock, nodes } = migrated(id);
    const units = Object.values(lock.units).filter((unit) => unit.kind === "operation");
    expect(units.length).toBe(nodes.length);
    for (const unit of units) {
      for (const target of TARGETS) {
        expect(unit.symbols[target]?.name, `${unit.key} ${target}`).toBeTruthy();
        // The docs anchor is spelled apart from its path (["users", "create"] is anchored "users-create").
        if (target !== "docs") expect(unit.symbols[target]!.path.at(-1), `${unit.key} ${target}`).toBe(unit.symbols[target]!.name);
      }
      expect(unit.canonical?.resourcePath.length, unit.key).toBeGreaterThan(0);
    }
  });

  it.each(KITS)("%s says what it did", (id) => {
    const { notes, v1 } = migrated(id);
    expect(notes[0]).toContain("lock format 1 migrated to format 2");
    const operations = Object.values(v1.units).filter((unit) => unit.kind === "operation").length;
    expect(notes[0]).toContain(`${operations} operation and ${Object.keys(v1.units).length - operations} type units`);
    // Every fixture was written from its own stored spec copy, so nothing is removed and no pin is refused.
    expect(notes.filter((note) => /could not be kept|no such operation|no schema/.test(note))).toEqual([]);
  });

  it.each(KITS)("%s gives byte-identical text on a second migration and on a format round trip", (id) => {
    const first = migrated(id);
    expect(migrated(id).text).toBe(first.text);
    expect(formatLock(first.lock)).toBe(first.text);
  });

  // What each kit shipped, from the surface-manifest v2 snapshots captured at the same commit as the locks
  // (test/fixtures/name-parity). The -polished kits share their spec with the unpolished one.
  it.each(KITS)("%s pins go, cli, mcp and docs to the names the kit shipped", (id) => {
    const { lock } = migrated(id);
    const snapshot = JSON.parse(readFileSync(resolve("test/fixtures/name-parity", `${id.replace(/-polished$/, "")}.json`), "utf8")) as {
      operations: Array<{ key: string; ts: { path: string[] }; python: { path: string[] }; go?: { service: string; method: string }; cli?: { argv: string[] }; mcp?: { tool?: string }; docs?: { resource: string; method: string } }>;
    };
    expect(snapshot.operations.length).toBe(Object.values(lock.units).filter((unit) => unit.kind === "operation").length);
    for (const op of snapshot.operations) {
      const unit = Object.values(lock.units).find((candidate) => candidate.route === op.key)!;
      expect(unit, op.key).toBeDefined();
      expect(unit.symbols.ts?.path, op.key).toEqual(op.ts.path);
      expect(unit.symbols.python?.path, op.key).toEqual(op.python.path);
      if (op.go) expect([unit.symbols.go?.path[0], unit.symbols.go?.name], op.key).toEqual([op.go.service, op.go.method]);
      if (op.cli) expect(unit.symbols.cli?.path, op.key).toEqual(op.cli.argv);
      if (op.mcp?.tool) expect(unit.symbols.mcp?.name, op.key).toBe(op.mcp.tool);
      if (op.docs) expect(unit.symbols.docs?.path, op.key).toEqual([op.docs.resource, op.docs.method]);
    }
  });

  it("the migrated pins give the same names when planned again, and docs travel with an unchanged contract", () => {
    const dir = join(ROOT, "harbor-polished");
    const project = loadProjectFile(join(dir, "lockstep.yaml"));
    const { graph, index } = openApi(join(dir, "openapi.yaml"));
    const { lock } = migrated("harbor-polished");
    const model = planClient(graph, clientConfigOf(project), lock);
    for (const contract of model.operations.values()) {
      const unit = Object.values(lock.units).find((candidate) => candidate.route === contract.key)!;
      for (const target of TARGETS) expect(contract.names[target]?.name, `${contract.key} ${target}`).toBe(unit.symbols[target]?.name);
      expect(unit.contract).toBe(contractDigest(index, { operation: contract.key }));
    }
  });

  it("pins an alias the v1 collision ladder chose over the method name, on TypeScript and Python", () => {
    // In the fixtures every alias equals its method; a kit whose ladder renamed a member must keep that member.
    const dir = join(ROOT, "widget");
    const project = loadProjectFile(join(dir, "lockstep.yaml"));
    const v1 = parseLockfileV1(JSON.parse(readFileSync(join(dir, "lockstep.lock"), "utf8")));
    const { graph } = openApi(join(dir, "openapi.yaml"));
    const [key, unit] = Object.entries(v1.units).find(([, candidate]) => candidate.kind === "operation" && candidate.method === "get")!;
    const renamed: LockfileV1 = { ...v1, units: { ...v1.units, [key]: { ...unit, alias: { js: "fetchOne", py: "fetch_one" } } } };
    const { lock, notes } = migrateLockV1(renamed, graph, clientConfigOf(project));
    const migratedUnit = operationUnitFor(lock, unit)!;
    expect(migratedUnit.symbols.ts?.name).toBe("fetchOne");
    expect(migratedUnit.symbols.python?.name).toBe("fetch_one");
    expect(migratedUnit.canonical?.verb).toEqual(["get"]);
    expect(notes.filter((note) => note.includes("could not be kept"))).toEqual([]);
    const model = planClient(graph, clientConfigOf(project), lock);
    expect(model.operations.get(migratedUnit.route!)!.names.ts?.name).toBe("fetchOne");
  });

  it("uses the nested style when a v1 unit's chain is longer than one", () => {
    const dir = join(ROOT, "harbor");
    const project = loadProjectFile(join(dir, "lockstep.yaml"));
    const v1 = parseLockfileV1(JSON.parse(readFileSync(join(dir, "lockstep.lock"), "utf8")));
    const { graph } = openApi(join(dir, "openapi.yaml"));
    expect(migrateLockV1(v1, graph, clientConfigOf(project)).notes[0]).toContain("pinned to the flat names");
    const unit = Object.values(v1.units).find((candidate) => candidate.kind === "operation")!;
    const deeper: LockfileV1 = { ...v1, units: { ...v1.units, [unit.key]: { ...unit, resourcePath: ["accounts", unit.resource!] } } };
    expect(migrateLockV1(deeper, graph, clientConfigOf(project)).notes[0]).toContain("pinned to the nested names");
  });

  it("keeps a unit whose operation the spec dropped under its old route, with its docs", () => {
    const dir = join(ROOT, "harbor-polished");
    const project = loadProjectFile(join(dir, "lockstep.yaml"));
    const v1 = parseLockfileV1(JSON.parse(readFileSync(join(dir, "lockstep.lock"), "utf8")));
    const { graph } = openApi(join(dir, "openapi.yaml"));
    const unit = Object.values(v1.units).find((candidate) => candidate.kind === "operation" && candidate.polishVersion)!;
    const gone: LockUnitV1 = { ...unit, key: "op:GET /v1/archived archivedThing", httpMethod: "GET", path: "/v1/archived" };
    const { lock, notes } = migrateLockV1({ ...v1, units: { ...v1.units, [gone.key]: gone } }, graph, clientConfigOf(project));
    const kept = lock.units["op:route:GET /v1/archived"]!;
    expect(kept.route).toBe("GET /v1/archived");
    expect(kept.docs).toEqual(unit.docs);
    expect(kept.symbols.ts?.name).toBe(unit.alias!.js);
    expect(kept.contract).toBe(`sha256:${unit.sourceHash}`);
    expect(notes.some((note) => note.includes("no such operation") && note.includes("op:route:GET /v1/archived"))).toBe(true);
  });
});

describe("reading a kit's lock", () => {
  it("hands a v1 file back for migration, and parseLock refuses it with found 1", () => {
    const dir = join(ROOT, "widget");
    const read = readLockFile(dir);
    expect(read.lock).toBeUndefined();
    expect(read.v1?.format).toBe(1);
    const raw = JSON.parse(readFileSync(join(dir, "lockstep.lock"), "utf8")) as unknown;
    expect(() => parseLock(raw)).toThrow(LockFormatError);
    try {
      parseLock(raw);
    } catch (error) {
      expect((error as LockFormatError).found).toBe(1);
    }
  });

  it("finds nothing in a folder without a lock", () => {
    expect(readLockFile(resolve("test/fixtures/client"))).toEqual({});
  });
});
