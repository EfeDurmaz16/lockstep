// Lock format 2 (design-pr3 3.11 and 4.17, M2.1): lockFrom writes one unit per operation, type and namespace of
// the model with six pinned spellings per operation; formatLock and parseLock round trip byte for byte; pins win
// over a colliding new operation on every target; a path rename with the same operationId keeps its name; docs
// travel only with an unchanged contract; parseLock refuses a v1 file with found 1. Graphs come from openApi, the
// product path. No HTTP: this is a file format.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClientModel, ResourceNode } from "../src/client/model.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { TARGETS } from "../src/client/targets/registry.js";
import { contractDigest } from "../src/graph/hash.js";
import { openApi } from "../src/graph/lower.js";
import { emptyLock, formatLock, lockFrom, LockFormatError, parseLock, unitKeyFor, type LockV2 } from "../src/lock/v2.js";

const BASE: ClientConfig = { identity: {}, mcpMode: "code" };
const WIDGETS = resolve("test/fixtures/client/widgets.yaml");
const WIDGETS_ADDED = resolve("test/fixtures/client/widgets-added.yaml");

function planned(path: string, text?: string, lock?: LockV2): { model: ClientModel; lock: LockV2 } {
  const { graph, index } = openApi(path, text === undefined ? {} : { text });
  const model = planClient(graph, BASE, lock);
  return { model, lock: lockFrom(model, index, lock) };
}

function names(model: ClientModel, key: string): Record<string, string | undefined> {
  const contract = model.operations.get(key as never)!;
  return Object.fromEntries(TARGETS.map((target) => [target, contract.names[target]?.path.join(" ")]));
}

function namespaces(node: ResourceNode): string[] {
  return [...(node.path.length ? [node.path.join(".")] : []), ...node.children.flatMap(namespaces)];
}

describe("lockFrom", () => {
  it("writes every operation, type and namespace unit of the model, with six pins per operation and the pagers", () => {
    const { graph, index } = openApi(WIDGETS);
    const model = planClient(graph, BASE);
    const lock = lockFrom(model, index);
    expect(lock.graph).toBe(model.graph);
    const operations = Object.values(lock.units).filter((unit) => unit.kind === "operation");
    expect(operations.map((unit) => unit.route).sort()).toEqual([...model.operations.keys()].sort());
    for (const contract of model.operations.values()) {
      const unit = lock.units[unitKeyFor(graph.operations.get(contract.key)!, index)]!;
      expect(unit.key).toBe(`op:id:${contract.operationId}`);
      expect(unit.contract).toBe(contractDigest(index, { operation: contract.key }));
      expect(unit.canonical).toEqual({ resourcePath: [...contract.resource], verb: [...contract.canonical.verb] });
      for (const target of TARGETS) expect(unit.symbols[target], `${contract.key} ${target}`).toEqual({ name: contract.names[target]!.name, path: [...contract.names[target]!.path] });
      for (const target of TARGETS) expect(unit.pager?.[target]).toBe(contract.page?.symbols[target]?.name);
    }
    expect(Object.values(lock.units).some((unit) => unit.pager && Object.keys(unit.pager).length > 0)).toBe(true);
    const types = Object.values(lock.units).filter((unit) => unit.kind === "type");
    expect(types.map((unit) => unit.key).sort()).toEqual([...model.types.keys()].map((id) => `type:${id}`).sort());
    for (const unit of types) expect(Object.keys(unit.symbols).sort()).toEqual(["go", "python", "ts"]);
    const spaces = Object.values(lock.units).filter((unit) => unit.kind === "namespace");
    expect(spaces.map((unit) => unit.key).sort()).toEqual(namespaces(model.resources).map((path) => `ns:${path}`).sort());
  });

  it("round trips through formatLock and parseLock byte for byte: units sorted, 2-space JSON, trailing newline", () => {
    const { lock } = planned(WIDGETS);
    const text = formatLock(lock);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.split("\n")[1]).toBe('  "format": 2,');
    const parsed = parseLock(JSON.parse(text));
    expect(formatLock(parsed)).toBe(text);
    expect(parsed).toEqual(JSON.parse(text));
    const keys = Object.keys(parsed.units);
    expect(keys).toEqual([...keys].sort());
    // Field order inside a unit does not depend on how it was assembled.
    const shuffled: LockV2 = { ...lock, units: Object.fromEntries(Object.entries(lock.units).reverse().map(([key, unit]) => [key, Object.fromEntries(Object.entries(unit).reverse())])) as LockV2["units"] };
    expect(formatLock(shuffled)).toBe(text);
  });

  it("gives the same lock twice and leaves an unchanged lock unchanged", () => {
    const first = planned(WIDGETS);
    expect(formatLock(planned(WIDGETS).lock)).toBe(formatLock(first.lock));
    expect(formatLock(planned(WIDGETS, undefined, first.lock).lock)).toBe(formatLock(first.lock));
  });

  it("carries docs and polish fields while the contract is unchanged, and drops them when it changes", () => {
    const { lock } = planned(WIDGETS);
    const key = "op:id:getWidget";
    lock.units[key] = { ...lock.units[key]!, docs: { summary: "Fetch one widget." }, polishVersion: "1", modelId: "operator", promptHash: "abc" };
    const same = planned(WIDGETS, undefined, lock).lock.units[key]!;
    expect([same.docs, same.polishVersion, same.modelId, same.promptHash]).toEqual([{ summary: "Fetch one widget." }, "1", "operator", "abc"]);

    const text = readFileSync(WIDGETS, "utf8").replace("          description: One widget\n", "          description: One widget, with its parts\n");
    const changed = planned(WIDGETS, text, lock).lock.units[key]!;
    expect(changed.contract).not.toBe(lock.units[key]!.contract);
    expect(changed.docs).toBeUndefined();
    expect([changed.polishVersion, changed.modelId, changed.promptHash]).toEqual(["", "", ""]);
    // The name is a pin, not prose: it stays whatever the contract does.
    expect(changed.symbols).toEqual(lock.units[key]!.symbols);
  });
});

describe("pins", () => {
  it("keep every existing name and pager on every target when a colliding operation is added", () => {
    const before = planned(WIDGETS);
    // Without the lock the new GET /v2/widgets/{id} takes `get`, and the shipped GET /widgets/{id} is renamed.
    const unpinned = planned(WIDGETS_ADDED).model;
    expect(unpinned.operations.get("GET /widgets/{id}" as never)!.names.ts!.name).not.toBe(before.model.operations.get("GET /widgets/{id}" as never)!.names.ts!.name);

    const after = planned(WIDGETS_ADDED, undefined, before.lock);
    for (const key of before.model.operations.keys()) expect(names(after.model, key), key).toEqual(names(before.model, key));
    for (const [key, unit] of Object.entries(before.lock.units)) {
      if (unit.kind !== "operation") continue;
      expect(after.lock.units[key]!.symbols, key).toEqual(unit.symbols);
      expect(after.lock.units[key]!.pager, key).toEqual(unit.pager);
    }
    const added = after.model.operations.get("GET /v2/widgets/{id}" as never)!;
    for (const target of TARGETS) {
      const shipped = [...before.model.operations.values()].map((contract) => contract.names[target]?.path.join(" "));
      expect(shipped, target).not.toContain(added.names[target]!.path.join(" "));
    }
    // The newcomer is pinned on all six targets from now on.
    expect(Object.keys(after.lock.units["op:id:getWidgetV2"]!.symbols).length).toBe(6);
  });

  it("keep an operation's name across a path rename with the same operationId", () => {
    const before = planned(WIDGETS);
    const renamed = readFileSync(WIDGETS, "utf8").replace("  /widgets/{id}:\n", "  /gadgets/{id}:\n");
    const after = planned(resolve("test/fixtures/client/renamed.yaml"), renamed, before.lock);
    for (const verb of ["get", "delete"] as const) {
      const old = `${verb.toUpperCase()} /widgets/{id}`;
      const moved = `${verb.toUpperCase()} /gadgets/{id}`;
      expect(after.model.operations.has(old as never)).toBe(false);
      expect(names(after.model, moved), moved).toEqual(names(before.model, old));
      const key = verb === "get" ? "op:id:getWidget" : "op:id:deleteWidget";
      expect(after.lock.units[key]!.route).toBe(moved);
      expect(after.lock.units[key]!.symbols).toEqual(before.lock.units[key]!.symbols);
    }
    // Planned fresh, the moved path would not be named as it was.
    const fresh = planned(resolve("test/fixtures/client/renamed.yaml"), renamed).model;
    expect(names(fresh, "GET /gadgets/{id}")).not.toEqual(names(before.model, "GET /widgets/{id}"));
  });
});

describe("lockFrom reads the earlier lock the way planClient does", () => {
  it("finds a unit written under the route key once the operationId is unique, and moves it to the id key", () => {
    const first = planned(WIDGETS);
    const unit = first.lock.units["op:id:getWidget"]!;
    const routed: LockV2 = { ...first.lock, units: { ...first.lock.units } };
    delete routed.units["op:id:getWidget"];
    routed.units["op:route:GET /widgets/{id}"] = { ...unit, key: "op:route:GET /widgets/{id}", symbols: { ...unit.symbols, ts: { name: "fetchOne", path: ["widgets", "fetchOne"] } }, docs: { summary: "Fetch." }, polishVersion: "1" };
    const next = planned(WIDGETS, undefined, routed);
    expect(next.model.operations.get("GET /widgets/{id}" as never)!.names.ts!.name).toBe("fetchOne");
    expect(next.lock.units["op:id:getWidget"]!.symbols.ts?.name).toBe("fetchOne");
    expect(next.lock.units["op:id:getWidget"]!.docs).toEqual({ summary: "Fetch." });
    expect(next.lock.units["op:route:GET /widgets/{id}"]).toBeUndefined();
  });

  it("keeps the earlier pin of a target the model names nothing for", () => {
    const { graph, index } = openApi(WIDGETS);
    const model = planClient(graph, BASE);
    const lock = lockFrom(model, index);
    // A target that emits no method for an operation (Go for a GraphQL field) holds no symbol in the model.
    const withoutGo: ClientModel = { ...model, operations: new Map([...model.operations].map(([key, contract]) => [key, { ...contract, names: { ...contract.names, go: undefined } }])) };
    const next = lockFrom(withoutGo, index, lock);
    for (const [key, unit] of Object.entries(lock.units)) {
      if (unit.kind === "operation") expect(next.units[key]!.symbols.go, key).toEqual(unit.symbols.go);
    }
    expect(Object.values(lockFrom(withoutGo, index).units).filter((unit) => unit.kind === "operation").every((unit) => unit.symbols.go === undefined)).toBe(true);
  });
});

describe("parseLock", () => {
  it("refuses a v1 file with found 1, and any other format with what it found", () => {
    const v1 = JSON.parse(readFileSync(resolve("test/fixtures/lock-v1/harbor/lockstep.lock"), "utf8")) as unknown;
    let thrown: unknown;
    try {
      parseLock(v1);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LockFormatError);
    expect((thrown as LockFormatError).found).toBe(1);
    expect((thrown as Error).message).toContain("format 1");
    expect(() => parseLock({ ...emptyLock(), format: 3 })).toThrow(/format 3/);
  });

  it("refuses a unit with an unknown target, a missing contract or a bad kind", () => {
    const { lock } = planned(WIDGETS);
    const [key, unit] = Object.entries(lock.units)[0]!;
    const withUnit = (value: unknown): unknown => ({ ...lock, units: { [key]: value } });
    expect(() => parseLock(withUnit({ ...unit, symbols: { ...unit.symbols, ruby: { name: "x", path: ["x"] } } }))).toThrow(/unknown target ruby/);
    expect(() => parseLock(withUnit({ ...unit, contract: "abc" }))).toThrow(/contract/);
    expect(() => parseLock(withUnit({ ...unit, kind: "field" }))).toThrow(/invalid kind/);
    expect(parseLock(emptyLock())).toEqual(emptyLock());
  });
});

const ALIAS_DIGEST_A = `sha256:${"a".repeat(64)}` as const;
const ALIAS_DIGEST_B = `sha256:${"b".repeat(64)}` as const;

describe("lock units carry aliases", () => {
  const unit = (extra: Record<string, unknown>) => ({
    kind: "operation",
    key: "op:notes.list",
    contract: ALIAS_DIGEST_A,
    symbols: { ts: { name: "list", path: ["notes", "list"] } },
    polishVersion: "",
    modelId: "",
    promptHash: "",
    ...extra,
  });
  const lockOf = (extra: Record<string, unknown>) => ({ format: 2, graph: ALIAS_DIGEST_B, polishVersion: "", modelId: "", promptHash: "", units: { "op:notes.list": unit(extra) } });

  it("parses aliases per target and writes them back in target order", () => {
    const lock = parseLock(lockOf({ aliases: { python: [["notes", "all"]], ts: [["notes", "all"], ["listNotes"]] } }));
    expect(lock.units["op:notes.list"]!.aliases).toEqual({ python: [["notes", "all"]], ts: [["notes", "all"], ["listNotes"]] });
    const text = formatLock(lock);
    expect(Object.keys((JSON.parse(text) as { units: Record<string, { aliases: object }> }).units["op:notes.list"]!.aliases)).toEqual(["ts", "python"]);
    expect(parseLock(JSON.parse(text))).toEqual(lock);
    expect(formatLock(parseLock(JSON.parse(text)))).toBe(text);
  });

  it("leaves a lock without aliases byte for byte as it was", () => {
    const lock = parseLock(lockOf({}));
    expect(lock.units["op:notes.list"]!).not.toHaveProperty("aliases");
    expect(formatLock(lock)).not.toContain("aliases");
  });

  it("refuses an unknown target and an empty alias path", () => {
    expect(() => parseLock(lockOf({ aliases: { rust: [["notes"]] } }))).toThrow(/names unknown target rust/);
    expect(() => parseLock(lockOf({ aliases: { ts: [[]] } }))).toThrow(/must be a non-empty path/);
    expect(() => parseLock(lockOf({ aliases: { ts: ["notes"] } }))).toThrow(/must be a list of strings/);
  });
});
