import { describe, expect, test } from "vitest";
import { goldenPath } from "../src/client/golden-path.js";
import type { ExampleValues, OperationContract, ResourceNode, Safety, WireField } from "../src/client/model.js";
import type { HttpMethod, OperationKind } from "../src/ir.js";
import type { OperationKey } from "../src/match/key.js";
import type { Use } from "../src/graph/types.js";

const STRING: Use = { scalar: { kind: "string" }, nullable: false, origin: "#" };
const FILE: Use = { scalar: { kind: "binary" }, nullable: false, origin: "#" };

function field(id: string, required = true, type: Use = STRING): WireField {
  const [where, wire] = id.includes(":") ? (id.split(":") as [WireField["in"], string]) : (["body", "body"] as const);
  return { id, in: where, wire, type, required, symbols: {} };
}

interface ContractSpec {
  method: HttpMethod;
  path: string;
  kind: OperationKind;
  resource: string[];
  fields?: WireField[];
  body?: OperationContract["body"];
  examples?: Partial<ExampleValues>;
  safety?: Safety["class"];
  deprecated?: boolean;
  variant?: boolean;
  sse?: boolean;
}

function contract(spec: ContractSpec): OperationContract {
  const key = `${spec.method.toUpperCase()} ${spec.path}` as OperationKey;
  return {
    key,
    route: { method: spec.method, path: spec.path },
    kind: spec.kind,
    resource: spec.resource,
    canonical: { verb: [spec.kind], full: [...spec.resource, spec.kind].join("."), rule: "crud", why: [] },
    names: {},
    fields: spec.fields ?? [],
    ...(spec.body ? { body: spec.body } : {}),
    response: spec.sse ? { kind: "sse" } : { kind: "json", type: STRING },
    auth: { required: false, alternatives: [] },
    retry: { class: "never", statuses: [], respectRetryAfter: false },
    idempotency: { mint: "never" },
    safety: { class: spec.safety ?? (spec.method === "get" ? "read" : spec.method === "delete" ? "destructive" : "write"), reason: "test" },
    errors: [],
    ...(spec.deprecated ? { deprecation: {} } : {}),
    cli: { group: spec.resource, command: spec.kind, flags: [], subject: [] },
    mcp: { tool: spec.kind, classicTool: spec.kind, access: "read" },
    docs: { anchor: spec.kind, page: [] },
    examples: { source: "synth", path: {}, query: {}, headers: {}, ...spec.examples },
    prose: {},
    ...(spec.variant ? { variant: { of: "GET /x" as OperationKey, name: "beta" } } : {}),
  };
}

function tree(nodes: Record<string, number>): ResourceNode {
  const node = (path: string[], count: number): ResourceNode => ({
    path,
    segment: path.at(-1) ?? "",
    symbols: {},
    classes: { ts: "", python: "", pythonAsync: "", go: "" },
    operations: Array.from({ length: count }, (_, index) => `GET /${path.join("/")}/${index}` as OperationKey),
    children: [],
  });
  return { ...node([], 0), children: Object.entries(nodes).map(([name, count]) => node([name], count)) };
}

function path(contracts: OperationContract[], sizes: Record<string, number>): string[] {
  return goldenPath(new Map(contracts.map((row) => [row.key, row])), tree(sizes));
}

describe("goldenPath", () => {
  test("ranks a list with no path parameter, then a small JSON create, then a get by the identity of a listed resource", () => {
    const contracts = [
      contract({ method: "get", path: "/orders/{id}", kind: "get", resource: ["orders"], fields: [field("path:id")], examples: { path: { id: "ord_1" } } }),
      contract({ method: "post", path: "/orders", kind: "create", resource: ["orders"], fields: [field("body:sku"), field("body:qty")], body: { encoding: "json", required: true, type: STRING, mode: "fields" }, examples: { body: { sku: "a", qty: 1 } } }),
      contract({ method: "get", path: "/orders", kind: "list", resource: ["orders"] }),
      contract({ method: "get", path: "/users", kind: "list", resource: ["users"] }),
      contract({ method: "post", path: "/orders/{id}/cancel", kind: "action", resource: ["orders"], safety: "destructive", fields: [field("path:id")], examples: { path: { id: "ord_1" } } }),
    ];
    // orders holds more operations than users, so its list comes first.
    expect(path(contracts, { orders: 4, users: 1 })).toEqual(["GET /orders", "GET /users", "POST /orders", "GET /orders/{id}"]);
  });

  test("drops what a newcomer cannot run: deprecated, variants, file uploads, stream-only answers, required inputs with no example, money and destroying calls", () => {
    const contracts = [
      contract({ method: "get", path: "/old", kind: "list", resource: ["old"], deprecated: true }),
      contract({ method: "get", path: "/beta", kind: "list", resource: ["beta"], variant: true }),
      contract({ method: "post", path: "/files", kind: "create", resource: ["files"], fields: [field("body:file", true, FILE)], body: { encoding: "multipart", required: true, type: STRING, mode: "fields" }, examples: { body: {} } }),
      contract({ method: "get", path: "/events", kind: "list", resource: ["events"], sse: true }),
      contract({ method: "get", path: "/search", kind: "list", resource: ["search"], fields: [field("query:q")] }),
      contract({ method: "post", path: "/refunds", kind: "create", resource: ["refunds"], safety: "money", body: { encoding: "form", required: false, type: STRING, mode: "value" } }),
      contract({ method: "delete", path: "/widgets/{id}", kind: "delete", resource: ["widgets"], fields: [field("path:id")], examples: { path: { id: "w" } } }),
      contract({ method: "post", path: "/ping", kind: "action", resource: ["ping"] }),
    ];
    // Only the action survives, in the last rank, so an API without a list still has a quickstart.
    expect(path(contracts, {})).toEqual(["POST /ping"]);
  });

  test("a create with more than six required fields, or a body that is not JSON, is not a quickstart create", () => {
    const wide = Array.from({ length: 7 }, (_, index) => field(`body:f${index}`));
    const contracts = [
      contract({ method: "post", path: "/wide", kind: "create", resource: ["wide"], fields: wide, body: { encoding: "json", required: true, type: STRING, mode: "fields" }, examples: { body: {} } }),
      contract({ method: "post", path: "/narrow", kind: "create", resource: ["narrow"], fields: wide.slice(0, 6), body: { encoding: "json", required: true, type: STRING, mode: "fields" }, examples: { body: {} } }),
    ];
    expect(path(contracts, {})).toEqual(["POST /narrow", "POST /wide"]);
  });

  test("a get whose resource has no list, or whose path parameter is not the item, waits for the last rank; ties go to the shorter route", () => {
    const contracts = [
      contract({ method: "get", path: "/accounts/{id}/balance", kind: "get", resource: ["accounts"], fields: [field("path:id")], examples: { path: { id: "a" } } }),
      contract({ method: "get", path: "/me/{id}", kind: "get", resource: ["me"], fields: [field("path:id")], examples: { path: { id: "m" } } }),
      contract({ method: "get", path: "/teams/{team}", kind: "get", resource: ["teams"], fields: [field("path:team")], examples: { path: { team: "t" } } }),
      contract({ method: "get", path: "/teams", kind: "list", resource: ["teams"] }),
    ];
    expect(path(contracts, { teams: 2 })).toEqual(["GET /teams", "GET /teams/{team}", "GET /me/{id}", "GET /accounts/{id}/balance"]);
  });
});
