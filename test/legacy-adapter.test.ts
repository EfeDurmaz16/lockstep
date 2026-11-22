// The adapter (design-pr3 5.3 M1.5, src/legacy-emit/adapter.ts) after the switch (m1-switch): the emitters read
// every name from the model through the adapter, and the old deciders are gone. What the old deciders gave is held
// by the name-parity snapshots (test/client-names-parity.test.ts, test/fixtures/name-parity) and by the kit bytes
// of the m1-switch references (byte-identical before and after the switch, the one Ably presence name aside).
// Kept here: one credential name and one env prefix through the adapter, the TypeScript member `client`, and lock
// pins reaching the SurfacePlan. No HTTP.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openApi } from "../src/graph/lower.js";
import { toLegacyIr } from "../src/graph/legacy.js";
import type { ApiGraph } from "../src/graph/types.js";
import type { ApiIR } from "../src/ir.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import type { ClientModel } from "../src/client/model.js";
import { operationUnitKeys } from "../src/client/units.js";
import { emptyLock, type LockUnitV2, type LockV2 } from "../src/lock/v2.js";
import type { Digest } from "../src/source/document.js";
import { adapterIdentity, adapterMember, adapterSurfacePlan } from "../src/legacy-emit/adapter.js";
import type { SurfacePlan } from "../src/legacy-emit/plan.js";
import { fixtureSpecs } from "./fixtures/graph-infra/graphs.js";

const CONFIG: ClientConfig = { identity: {}, mcpMode: "code", defaultNesting: "flat", readOwnerHints: false };

interface Case { id: string; path: string }

/** The planner's own fixtures beside the top-level ones: client-member.yaml wants the TypeScript member `client`. */
const CLIENT_FIXTURES = ["client-member", "widgets", "widgets-added"].map((name) => ({ id: `client/${name}`, path: `test/fixtures/client/${name}.yaml` }));

function cases(): Case[] {
  const fixtures = [...fixtureSpecs().map(({ id, path }) => ({ id, path })), ...CLIENT_FIXTURES];
  const corpus = process.env.LOCKSTEP_CORPUS_SPECS
    ? Object.entries(JSON.parse(readFileSync(process.env.LOCKSTEP_CORPUS_SPECS, "utf8")) as Record<string, string>).map(([id, path]) => ({ id, path }))
    : [];
  return [...fixtures, ...corpus];
}

interface Planned { graph: ApiGraph; model: ClientModel; legacy: ApiIR }

/** The model planned from the lowered graph, and the legacy view the emitters read. Undefined for a document openApi refuses. */
function planned(path: string): Planned | undefined {
  let graph: ApiGraph;
  try {
    graph = openApi(path, { readOwnerHints: false }).graph;
  } catch {
    return undefined;
  }
  return { graph, model: planClient(graph, CONFIG), legacy: toLegacyIr(graph) };
}

const all = cases();

/* ------------------------------------------------------------------------
 * Identity: one credential name, one env prefix.
 * --------------------------------------------------------------------- */

describe("identity through the adapter", () => {
  it.each(all.map((entry) => [entry.id, entry.path] as const))("%s: every surface reads one credential name and one base URL name", (_id, path) => {
    const plan = planned(path);
    if (!plan) return;
    const identity = adapterIdentity(plan.model);
    const credential = new Set([identity.brand.apiKeyEnv, identity.ts.tokenEnv, identity.python.tokenEnv, identity.go.tokenEnv, identity.cli.env.apiKey, identity.mcp.tokenEnv]);
    const baseUrl = new Set([identity.brand.baseUrlEnv, identity.ts.baseUrlEnv, identity.python.baseUrlEnv, identity.go.baseUrlEnv, identity.cli.env.baseUrl, identity.mcp.baseUrlEnv]);
    expect([...credential]).toEqual([plan.model.identity.credentialEnv]);
    expect([...baseUrl]).toEqual([plan.model.identity.baseUrlEnv]);
    expect(plan.model.identity.credentialEnv).toBe(`${plan.model.identity.envPrefix}_API_KEY`);
    expect(identity.python.logEnv).toBe(`${plan.model.identity.envPrefix}_LOG`);
  });
});

describe("the TypeScript resource classes own the member `client`", () => {
  it("an operation that wants it steps to its fallback on TypeScript and keeps it on Python, as resourceAliasMaps does", () => {
    const plan = planned("test/fixtures/client/client-member.yaml")!;
    const key = "GET /widgets/{id}/client";
    expect(plan.model.operations.get(key as never)!.canonical.full).toBe("widgets.client");
    expect(adapterMember(plan.model, key as never, "ts")).toEqual({ namespace: "widgets", method: "clientWidget", path: ["widgets", "clientWidget"] });
    expect(adapterMember(plan.model, key as never, "python")).toEqual({ namespace: "widgets", method: "client", path: ["widgets", "client"] });
  });
});

/* ------------------------------------------------------------------------
 * A lock: pins win in the projection too.
 * --------------------------------------------------------------------- */

describe("pins in a LockV2 reach the SurfacePlan", () => {
  it("ts and python pins replace the planned method names and leave the rest as planned", () => {
    const path = "examples/harbor/openapi.yaml";
    const plan = planned(path)!;
    const [first, second] = [...plan.model.operations.values()];
    const units: Record<string, LockUnitV2> = {};
    const keys = operationUnitKeys(plan.graph);
    for (const [contract, ts, python] of [[first!, "fetchEverything", "fetch_everything"], [second!, "makeOne", "make_one"]] as const) {
      const key = keys.get(contract.key)!;
      units[key] = {
        kind: "operation",
        key,
        contract: "" as Digest,
        symbols: {
          ts: { name: ts, path: [contract.names.ts!.path[0]!, ts] },
          python: { name: python, path: [contract.names.python!.path[0]!, python] },
        },
        route: contract.key,
        polishVersion: "",
        modelId: "",
        promptHash: "",
      };
    }
    const lock: LockV2 = { ...emptyLock(), graph: plan.model.graph, units };
    const pinned = planClient(plan.graph, CONFIG, lock);
    const projected = adapterSurfacePlan(pinned, plan.graph);
    const unpinned = adapterSurfacePlan(plan.model, plan.graph);
    const row = (surface: SurfacePlan, key: string) => surface.operations[[...pinned.operations.keys()].indexOf(key as never)]!;
    expect(row(projected, first!.key).semantic.ts.method).toBe("fetchEverything");
    expect(row(projected, first!.key).semantic.py.method).toBe("fetch_everything");
    expect(row(projected, second!.key).semantic.ts.method).toBe("makeOne");
    expect(row(projected, second!.key).semantic.py.method).toBe("make_one");
    expect(adapterMember(pinned, first!.key, "ts")).toEqual({ namespace: first!.names.ts!.path[0], method: "fetchEverything", path: [first!.names.ts!.path[0], "fetchEverything"] });
    // Every other operation, and the raw ids, are as planned without the lock.
    const others = (surface: SurfacePlan) => surface.operations.filter((_entry, at) => at > 1).map((entry) => [entry.semantic.ts.method, entry.semantic.py.method]);
    expect([...pinned.operations.keys()].slice(0, 2)).toEqual([first!.key, second!.key]);
    expect(others(projected)).toEqual(others(unpinned));
    expect(projected.operations.map((entry) => entry.raw)).toEqual(unpinned.operations.map((entry) => entry.raw));
  });
});
