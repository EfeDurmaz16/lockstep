// planClient (design-pr3 4.10): pure, frozen, lock pins win on every target, a colliding new operation keeps
// every existing name, nesting by default with flat aliases, owner hints over inference, and the defaults of
// design section 10 (bearer fallback, idempotency keys left to the caller). Graphs come from graphFromLegacyIr over
// the frozen v1 parser, or are written by hand; no HTTP.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indexGraph } from "../src/graph/index.js";
import { contractDigest } from "../src/graph/hash.js";
import type { ApiGraph, PaginationFact } from "../src/graph/types.js";
import type { ClientModel } from "../src/client/model.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { operationUnitKeys } from "../src/client/units.js";
import { TARGETS } from "../src/client/targets/registry.js";
import { emptyLock, LOCK_FORMAT, type LockUnitV2, type LockV2 } from "../src/lock/v2.js";
import { fact, literalGraph } from "./support/graph-literal.js";
import { legacyGraph } from "./fixtures/graph-infra/graphs.js";

const BASE: ClientConfig = { identity: {}, mcpMode: "code" };
const WIDGETS = "test/fixtures/client/widgets.yaml";
const WIDGETS_ADDED = "test/fixtures/client/widgets-added.yaml";
const NESTED = "test/fixtures/traps-pr3/nested-resources.yaml";

/** The model as JSON, Maps as entry lists, so two models compare byte for byte. */
function serialize(model: ClientModel): string {
  return JSON.stringify(model, (_key, value: unknown) => (value instanceof Map ? [...value.entries()] : value instanceof Set ? [...value] : value));
}

/** The lock a generation would write for `model` (lockFrom is stage m2-kit's; this is the shape it fills). */
function lockOf(model: ClientModel, graph: ApiGraph): LockV2 {
  const index = indexGraph(graph);
  const keys = operationUnitKeys(graph);
  const units: Record<string, LockUnitV2> = {};
  for (const contract of model.operations.values()) {
    const key = keys.get(contract.key)!;
    const symbols: LockUnitV2["symbols"] = {};
    const pager: NonNullable<LockUnitV2["pager"]> = {};
    for (const target of TARGETS) {
      const symbol = contract.names[target];
      if (symbol) symbols[target] = { name: symbol.name, path: [...symbol.path] };
      const paged = contract.page?.symbols[target];
      if (paged) pager[target] = paged.name;
    }
    units[key] = {
      kind: "operation",
      key,
      contract: contractDigest(index, { operation: contract.key }),
      canonical: { resourcePath: [...contract.resource], verb: [...contract.canonical.verb] },
      symbols,
      ...(Object.keys(pager).length ? { pager } : {}),
      route: contract.key,
      polishVersion: "",
      modelId: "",
      promptHash: "",
    };
  }
  return { ...emptyLock(), graph: model.graph, units };
}

function namesOf(model: ClientModel, key: string): Record<string, string | undefined> {
  const contract = model.operations.get(key as never)!;
  return Object.fromEntries(TARGETS.map((target) => [target, contract.names[target]?.path.join(" ")]));
}

describe("planClient is pure", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });

  it("gives byte-identical JSON for the same inputs, and reads no file, no environment and no clock", () => {
    const { graph } = legacyGraph(WIDGETS);
    const first = serialize(planClient(graph, BASE));

    const fsCalls: string[] = [];
    for (const name of ["readFileSync", "readdirSync", "existsSync", "statSync", "openSync", "readFile", "writeFileSync"] as const) {
      vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
        fsCalls.push(`${name}(${String(args[0])})`);
        throw new Error(`planClient called fs.${name}`);
      }) as never);
    }
    syncBuiltinESMExports();
    const envReads: string[] = [];
    const realEnv = process.env;
    process.env = new Proxy(realEnv, {
      get(target, key) {
        envReads.push(String(key));
        return Reflect.get(target, key);
      },
      has(target, key) {
        envReads.push(String(key));
        return Reflect.has(target, key);
      },
      ownKeys(target) {
        envReads.push("*");
        return Reflect.ownKeys(target);
      },
    });
    const RealDate = Date;
    let clock = 0;
    class SpyDate extends RealDate {
      constructor(...args: ConstructorParameters<typeof Date>) {
        clock += 1;
        super(...args);
      }
      static override now(): number {
        clock += 1;
        return RealDate.now();
      }
    }
    globalThis.Date = SpyDate as DateConstructor;
    const realNow = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => {
      clock += 1;
      return realNow();
    });
    let second: string;
    try {
      second = serialize(planClient(graph, BASE));
    } finally {
      process.env = realEnv;
      globalThis.Date = RealDate;
    }
    expect(fsCalls).toEqual([]);
    expect(envReads).toEqual([]);
    expect(clock).toBe(0);
    expect(second).toBe(first);
  });

  it("returns a frozen model", () => {
    const { graph } = legacyGraph(WIDGETS);
    const model = planClient(graph, BASE);
    const contract = [...model.operations.values()][0]!;
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(contract)).toBe(true);
    expect(Object.isFrozen(contract.names.ts)).toBe(true);
    expect(Object.isFrozen(contract.fields)).toBe(true);
    expect(() => {
      (contract as { kind: string }).kind = "action";
    }).toThrow();
  });
});

describe("lock pins", () => {
  it("win their slot on every target", () => {
    const { graph } = legacyGraph(WIDGETS);
    const model = planClient(graph, BASE);
    const key = "GET /widgets/{id}";
    const lock = lockOf(model, graph);
    const unit = lock.units[operationUnitKeys(graph).get(key as never)!]!;
    unit.symbols = {
      ts: { name: "fetchOne", path: ["widgets", "fetchOne"] },
      python: { name: "fetch_one", path: ["widgets", "fetch_one"] },
      go: { name: "FetchOne", path: ["Widgets", "FetchOne"] },
      cli: { name: "fetch-one", path: ["widgets", "fetch-one"] },
      mcp: { name: "widget_shop_fetch_one", path: ["widget_shop_fetch_one"] },
      docs: { name: "widgets-fetch-one", path: ["widgets", "fetchOne"] },
    };
    const pinned = planClient(graph, BASE, lock);
    expect(namesOf(pinned, key)).toEqual({
      ts: "widgets fetchOne",
      python: "widgets fetch_one",
      go: "Widgets FetchOne",
      cli: "widgets fetch-one",
      mcp: "widget_shop_fetch_one",
      docs: "widgets fetchOne",
    });
    for (const target of TARGETS) expect(pinned.operations.get(key as never)!.names[target]!.pinned).toBe(true);
    // Everything else is unchanged.
    for (const other of model.operations.keys()) {
      if (other !== key) expect(namesOf(pinned, other)).toEqual(namesOf(model, other));
    }
  });

  it("keep every existing name on every target when a colliding operation is added", () => {
    const before = legacyGraph(WIDGETS).graph;
    const model = planClient(before, BASE);
    const lock = lockOf(model, before);
    const after = legacyGraph(WIDGETS_ADDED).graph;

    // Without the lock the new GET /v2/widgets/{id} takes `get` and the shipped GET /widgets/{id} is renamed.
    const unpinned = planClient(after, BASE);
    expect(unpinned.operations.get("GET /widgets/{id}" as never)!.names.ts!.name).not.toBe("get");

    const pinned = planClient(after, BASE, lock);
    for (const key of model.operations.keys()) expect(namesOf(pinned, key)).toEqual(namesOf(model, key));
    for (const contract of model.operations.values()) {
      const kept = pinned.operations.get(contract.key)!;
      for (const target of TARGETS) expect(kept.page?.symbols[target]?.name).toBe(contract.page?.symbols[target]?.name);
    }
    // The newcomer steps aside on every target instead.
    const added = pinned.operations.get("GET /v2/widgets/{id}" as never)!;
    expect(added.names.ts!.path).toEqual(["widgets", "getWidgetV2"]);
    for (const target of TARGETS) {
      const shipped = [...model.operations.values()].map((contract) => contract.names[target]?.path.join(" "));
      expect(shipped).not.toContain(added.names[target]!.path.join(" "));
    }
  });

  it("finds a renamed path by its operationId", () => {
    const { graph } = legacyGraph(WIDGETS);
    const model = planClient(graph, BASE);
    const lock = lockOf(model, graph);
    const unit = lock.units["op:id:getWidget"]!;
    unit.symbols.ts = { name: "fetchOne", path: ["widgets", "fetchOne"] };
    unit.route = "GET /old/widgets/{id}" as never;
    expect(planClient(graph, BASE, lock).operations.get("GET /widgets/{id}" as never)!.names.ts!.name).toBe("fetchOne");
  });

  it("an empty lock changes nothing", () => {
    const { graph } = legacyGraph(WIDGETS);
    expect(serialize(planClient(graph, BASE, { ...emptyLock(), format: LOCK_FORMAT }))).toBe(serialize(planClient(graph, BASE)));
  });
});

describe("nesting", () => {
  it("nests by default and keeps the flat spelling as a deprecated alias", () => {
    const { graph } = legacyGraph(NESTED);
    const nested = planClient(graph, BASE);
    const flat = planClient(graph, { ...BASE, defaultNesting: "flat" });
    expect(nested.style.nesting).toBe("nested");
    expect(flat.style.nesting).toBe("flat");
    const chained = [...nested.operations.values()].filter((contract) => contract.resource.length > 1);
    expect(chained.length).toBeGreaterThan(0);
    let aliased = 0;
    for (const contract of chained) {
      const ts = contract.names.ts!;
      expect(ts.path.length).toBe(contract.resource.length + 1);
      const was = flat.operations.get(contract.key)!.names.ts!;
      // Code written against the name the flat kit gave this operation still resolves: through the alias, or,
      // when the flat spelling is the operation's own flat namespace and member (terminalReaders.list is
      // terminal.readers.list's class under the client field every kit keeps), through that field itself.
      const own = was.path.length === 2 && was.path[0] === ts.namespace && was.path[1] === ts.name;
      if (own) {
        expect(ts.aliases).toBeUndefined();
        continue;
      }
      aliased += 1;
      expect(ts.aliases).toEqual([was.path]);
      expect(contract.names.python!.aliases?.length).toBe(1);
      expect(contract.names.cli!.aliases?.length).toBe(1);
    }
    expect(aliased).toBeGreaterThan(0);
    // Targets without nesting spell one joined namespace and a ledger row says so.
    const sample = chained[0]!;
    expect(nested.ledger.some((row) => row.construct === "resource.nesting" && row.subject === sample.key && row.target === "go" && row.status === "degraded")).toBe(true);
  });
});

describe("owner hints", () => {
  const graph = literalGraph({
    title: "Hinted API",
    operations: [
      { method: "get", path: "/v1/accounts/{id}/members", operationId: "listAccountMembers", hints: { vendor: "fern", group: fact(["members"]), method: fact("listAll") } },
      { method: "get", path: "/v1/accounts", operationId: "listAccounts" },
    ],
  });

  it("outrank inference when read", () => {
    const model = planClient(graph, { ...BASE, defaultNesting: "flat" });
    const hinted = model.operations.get("GET /v1/accounts/{id}/members" as never)!;
    expect(hinted.names.ts!.path).toEqual(["members", "listAll"]);
    expect(hinted.canonical.rule).toBe("owner-hint.fern");
  });

  it("are ignored when readOwnerHints is false", () => {
    const model = planClient(graph, { ...BASE, defaultNesting: "flat", readOwnerHints: false });
    expect(model.operations.get("GET /v1/accounts/{id}/members" as never)!.names.ts!.path).not.toEqual(["members", "listAll"]);
  });
});

describe("policies", () => {
  it("leaves idempotency keys to the caller unless the config says when-declared", () => {
    const { graph } = legacyGraph(WIDGETS);
    const create = (config: ClientConfig) => planClient(graph, config).operations.get("POST /widgets" as never)!;
    expect(create(BASE).idempotency).toEqual({ mint: "never" });
    expect(create(BASE).retry.class).toBe("never");
    const keyed = create({ ...BASE, idempotency: { mint: "when-declared", header: "Idempotency-Key" } });
    expect(keyed.idempotency).toEqual({ header: "Idempotency-Key", mint: "when-declared" });
    expect(keyed.retry.class).toBe("with-key");
    expect(create(BASE).safety.class).toBe("write");
    expect(planClient(graph, BASE).operations.get("POST /widgets/{id}/refund" as never)!.safety.class).toBe("money");
    expect(planClient(graph, BASE).operations.get("POST /widgets/{id}/refund" as never)!.mcp.access).toBe("destructive");
  });

  it("falls back to a bearer token for a spec with no scheme, unless the config says none", () => {
    const { graph } = legacyGraph(WIDGETS);
    const auth = (config: ClientConfig) => planClient(graph, config).operations.get("GET /widgets" as never)!.auth;
    const model = planClient(graph, BASE);
    expect(auth(BASE)).toEqual({ required: false, alternatives: [], fallback: { placement: "bearer", env: model.identity.credentialEnv, source: "default" } });
    expect(auth({ ...BASE, auth: { fallback: "none" } }).fallback).toBeUndefined();
    expect(auth({ ...BASE, auth: { fallback: { header: "X-Api-Key" } } }).fallback).toEqual({ placement: { header: "X-Api-Key" }, env: model.identity.credentialEnv, source: "config" });
  });

  it("reads the declared scheme with the one credential name", () => {
    const { graph } = legacyGraph("examples/harbor/openapi.yaml");
    const model = planClient(graph, BASE);
    const contract = [...model.operations.values()][0]!;
    expect(contract.auth.alternatives.length).toBeGreaterThan(0);
    expect(contract.auth.alternatives[0]![0]!.env).toBe(model.identity.credentialEnv);
    expect(contract.auth.fallback).toBeUndefined();
  });

  it("lets lockstep.yaml pagination outrank the graph's", () => {
    const { graph } = legacyGraph(WIDGETS);
    const page: PaginationFact = { scheme: { kind: "offset", in: { in: "query", name: "cursor" } }, itemsPath: ["data"], limit: { in: "query", name: "limit" } };
    const model = planClient(graph, { ...BASE, pagination: { listWidgets: page } });
    const list = model.operations.get("GET /widgets" as never)!;
    expect(list.page?.scheme.kind).toBe("offset");
    expect(list.page?.source).toBe("config");
    expect(list.fields.find((field) => field.wire === "limit")?.role).toBe("page-size");
  });
});
