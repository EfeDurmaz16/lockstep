// The planner's settings in lockstep.yaml (design-pr3 3.10, decisions 2, 3, 8, 9): hints, safety, pagination,
// idempotency and auth are parsed by src/project.ts with the project file's error style, and clientConfigOf hands them
// to planClient, where they change the plan. No HTTP.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadProjectFile, type ProjectConfig } from "../src/project.js";
import { clientConfigOf, planClient } from "../src/client/plan.js";
import { openApi } from "../src/graph/lower.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function project(yaml: string): ProjectConfig {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-client-config-"));
  dirs.push(dir);
  const path = join(dir, "lockstep.yaml");
  writeFileSync(path, yaml);
  return loadProjectFile(path);
}

const WIDGETS = "test/fixtures/client/widgets.yaml";
const CLOUDFLARE = "test/fixtures/hints/cloudflare-slice.json";

const FULL = `
spec: openapi.yaml
hints: off
safety:
  deleteWidget: write
  "POST /widgets": money
pagination:
  listWidgets:
    scheme: cursor
    param: cursor
    next: next_cursor
    items: data
    limit: limit
  "GET /pages":
    scheme: page
    param: { in: body, name: page }
    start: 0
    totalPages: meta.pages
    current: meta.page
idempotency:
  mint: when-declared
  header: Idempotency-Key
auth:
  fallback:
    header: X-Api-Key
`;

describe("lockstep.yaml planner settings", () => {
  it("parses every block", () => {
    const parsed = project(FULL);
    expect(parsed.hints).toBe(false);
    expect(parsed.safety).toEqual({ deleteWidget: "write", "POST /widgets": "money" });
    expect(parsed.pagination).toEqual({
      listWidgets: { scheme: { kind: "cursor", in: { in: "query", name: "cursor" }, nextPath: ["next_cursor"] }, itemsPath: ["data"], limit: { in: "query", name: "limit" } },
      "GET /pages": { scheme: { kind: "page", in: { in: "body", name: "page" }, start: 0, terminal: { currentPath: ["meta", "page"], totalPagesPath: ["meta", "pages"] } }, itemsPath: [] },
    });
    expect(parsed.idempotency).toEqual({ mint: "when-declared", header: "Idempotency-Key" });
    expect(parsed.auth).toEqual({ fallback: { header: "X-Api-Key" } });
  });

  it("leaves every block out when the file has none", () => {
    const parsed = project("spec: openapi.yaml\n");
    for (const key of ["hints", "safety", "pagination", "idempotency", "auth"] as const) expect(parsed[key]).toBeUndefined();
  });

  it("reads hints: on, and the YAML booleans", () => {
    expect(project("hints: on\n").hints).toBe(true);
    expect(project("hints: false\n").hints).toBe(false);
  });

  it("reads the other page schemes and a dotted path with an index", () => {
    const parsed = project(`
pagination:
  a: { scheme: afterId, param: starting_after, id: data.-1.id, hasMore: has_more, items: data }
  b: { scheme: offset, param: offset, total: meta.total }
  c: { scheme: linkHeader }
  d: { scheme: nextUrl, next: links.next }
  e: { scheme: page, param: page }
`);
    expect(parsed.pagination).toEqual({
      a: { scheme: { kind: "afterId", in: { in: "query", name: "starting_after" }, idPath: ["data", -1, "id"], hasMorePath: ["has_more"] }, itemsPath: ["data"] },
      b: { scheme: { kind: "offset", in: { in: "query", name: "offset" }, totalPath: ["meta", "total"] }, itemsPath: [] },
      c: { scheme: { kind: "linkHeader", rel: "next" }, itemsPath: [] },
      d: { scheme: { kind: "nextUrl", nextPath: ["links", "next"], sameOrigin: true }, itemsPath: [] },
      e: { scheme: { kind: "page", in: { in: "query", name: "page" }, start: 1, terminal: "emptyPage" }, itemsPath: [] },
    });
  });

  it.each([
    ["hints: maybe\n", 'hints must be on or off, got "maybe"'],
    ["safety: [read]\n", 'safety must map an operationId or "METHOD /path" to a setting'],
    ["safety:\n  listWidgets: dangerous\n", 'safety.listWidgets must be read, write, destructive or money, got "dangerous"'],
    ["pagination:\n  listWidgets: { scheme: scroll }\n", 'pagination.listWidgets.scheme must be cursor, afterId, page, offset, linkHeader or nextUrl, got "scroll"'],
    ["pagination:\n  listWidgets: { scheme: cursor, next: next_cursor }\n", "pagination.listWidgets.param is required for scheme cursor"],
    ["pagination:\n  listWidgets: { scheme: cursor, param: cursor }\n", "pagination.listWidgets.next is required for scheme cursor"],
    ["pagination:\n  listWidgets: { scheme: page, param: page, start: 2 }\n", "pagination.listWidgets.start must be 0 or 1"],
    ["pagination:\n  listWidgets: { scheme: cursor, param: cursor, next: next_cursor, size: 10 }\n", "pagination.listWidgets has unknown key: size"],
    ["pagination:\n  listWidgets: { scheme: cursor, param: { in: path, name: c }, next: n }\n", "pagination.listWidgets.param.in must be query, body or header"],
    ["idempotency: when-declared\n", "idempotency must be an object"],
    ["idempotency:\n  mint: always\n", 'idempotency.mint must be never or when-declared, got "always"'],
    ["idempotency:\n  header: not a header\n", "idempotency.header must be an HTTP header name"],
    ["auth:\n  fallback: basic\n", 'auth.fallback must be bearer, none or { header: <name> }, got "basic"'],
    ["auth:\n  fallback: { query: key }\n", "auth.fallback has unknown key: query"],
    ["auth:\n  scheme: bearer\n", "auth has unknown key: scheme"],
  ])("refuses %j", (yaml, message) => {
    expect(() => project(yaml)).toThrow(message);
  });
});

describe("clientConfigOf hands the settings to planClient", () => {
  it("maps every block", () => {
    const config = clientConfigOf(project(FULL));
    expect(config.readOwnerHints).toBe(false);
    expect(config.safety).toEqual({ operations: { deleteWidget: "write", "POST /widgets": "money" } });
    expect(Object.keys(config.pagination ?? {})).toEqual(["listWidgets", "GET /pages"]);
    expect(config.idempotency).toEqual({ mint: "when-declared", header: "Idempotency-Key" });
    expect(config.auth).toEqual({ fallback: { header: "X-Api-Key" } });
  });

  it("reads mcp.auth as an alias of auth.fallback, and auth.fallback wins over it", () => {
    expect(clientConfigOf(project("mcp:\n  auth: none\n")).auth).toEqual({ fallback: "none" });
    expect(clientConfigOf(project("mcp:\n  auth: header:x-key\n")).auth).toEqual({ fallback: { header: "x-key" } });
    expect(clientConfigOf(project("mcp:\n  auth: none\nauth:\n  fallback: bearer\n")).auth).toEqual({ fallback: "bearer" });
    expect(clientConfigOf(project("spec: openapi.yaml\n")).auth).toBeUndefined();
  });

  it("changes the plan: safety, pagination, idempotency and the auth fallback", () => {
    const config = clientConfigOf(project(FULL));
    const { graph } = openApi(WIDGETS, { readOwnerHints: config.readOwnerHints });
    const model = planClient(graph, config);
    const defaults = planClient(graph, clientConfigOf(undefined));
    const op = (key: string) => model.operations.get(key as never)!;
    const plain = (key: string) => defaults.operations.get(key as never)!;

    expect(plain("DELETE /widgets/{id}").safety.class).toBe("destructive");
    expect(op("DELETE /widgets/{id}").safety).toEqual({ class: "write", reason: "config" });
    expect(op("POST /widgets").safety).toEqual({ class: "money", reason: "config" });
    expect(op("POST /widgets").mcp.access).toBe("destructive");

    expect(op("GET /widgets").page?.source).toBe("config");
    expect(op("GET /widgets").page?.scheme).toEqual({ kind: "cursor", in: { in: "query", name: "cursor" }, nextPath: ["next_cursor"] });

    expect(plain("POST /widgets").idempotency).toEqual({ mint: "never" });
    expect(op("POST /widgets").idempotency).toEqual({ header: "Idempotency-Key", mint: "when-declared" });
    expect(op("POST /widgets").retry.class).toBe("with-key");
  });

  it("auth.fallback none turns the bearer fallback off, a header sends the credential there", () => {
    const { graph } = openApi(WIDGETS);
    if (graph.auth.schemes.size !== 0) throw new Error("the widgets fixture must declare no security scheme");
    const of = (yaml: string) => planClient(graph, clientConfigOf(project(yaml))).operations.get("GET /widgets" as never)!.auth.fallback;
    expect(of("spec: openapi.yaml\n")).toEqual({ placement: "bearer", env: "WIDGET_SHOP_API_KEY", source: "default" });
    expect(of("auth:\n  fallback: none\n")).toBeUndefined();
    expect(of("auth:\n  fallback: { header: X-Api-Key }\n")).toEqual({ placement: { header: "X-Api-Key" }, env: "WIDGET_SHOP_API_KEY", source: "config" });
  });

  it("hints: off plans without the owner's names", () => {
    const on = clientConfigOf(project("spec: openapi.yaml\n"));
    const off = clientConfigOf(project("hints: off\n"));
    const hinted = planClient(openApi(CLOUDFLARE, { readOwnerHints: on.readOwnerHints }).graph, on);
    const plain = planClient(openApi(CLOUDFLARE, { readOwnerHints: off.readOwnerHints }).graph, off);
    const rules = (model: typeof hinted) => new Set([...model.operations.values()].map((contract) => contract.canonical.rule));
    expect([...rules(hinted)].some((rule) => rule.startsWith("owner-hint"))).toBe(true);
    expect([...rules(plain)].some((rule) => rule.startsWith("owner-hint"))).toBe(false);
  });
});
