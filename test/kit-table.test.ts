// The kit table (design-pr7 4.1, 4.8 and 5.1, stage T0) is a projection of the model, not a second model: this
// file checks it field by field against the ClientModel on Harbor and Adyen Checkout, checks the type rows are
// each decl once and closed under reference, that the files round-trip through tableFromFiles, and, at the type
// level, that the Shape to ShapeRow projection is total and the descriptor and wirekit seams fit.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, expectTypeOf, it } from "vitest";
import type { ClientModel, OperationContract } from "../src/client/model.js";
import { planClient } from "../src/client/plan.js";
import { descriptorOf, type OperationDescriptorData } from "../src/emit/descriptor.js";
import { exampleIdOf, examplePurposesOf } from "../src/examples/types.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { isTypeRef, type ApiGraph, type GraphIndex, type TypeId, type Use } from "../src/graph/types.js";
import { inputsOf } from "../src/kit/inputs.js";
import { buildKitTable, confirmLevel, rowRefs, toolTitles, TOOL_TITLE_MAX } from "../src/kit-table/build.js";
import { KEY_MAP, refsOfShape, type ScalarKindsMatch, type ShapeKindsMatch } from "../src/kit-table/shapes.js";
import { packFiles, packNumber } from "../src/kit-table/pack.js";
import { tableFiles, tableKitFiles, TABLE_DIR } from "../src/kit-table/write.js";
import {
  PACK_ARRAY,
  PACK_DIGITS,
  PACK_OBJECT,
  PACK_REF,
  readKitTable,
  tableFromFiles,
  tableFromMemory,
  TABLE_INDEX_FILE,
  Unpacker,
  type KitTable,
  type OperationRow,
  type SdkDescriptorRow,
  type ShapeRow,
  type TableGroupFile,
  type UseRow,
} from "../src/kit-runtime/core/row.js";
import { resolveUse, typeLookup, validateValue } from "../src/kit-runtime/core/shapes.js";
import type { SdkCallInput } from "../src/kit-runtime/core/sdk-bridge.js";
import type { CallArgs } from "../src/wirekit/protocol.js";

const ROOT = resolve(".");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-table-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Planned { graph: ApiGraph; index: GraphIndex; model: ClientModel; table: KitTable }

/** The graph, model and table `lockstep generate` plans for a spec with no project file. */
function planned(spec: string): Planned {
  const text = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text });
  const graph = graphOfView(legacyApi(spec, { text }));
  const index = indexGraph(graph);
  const model = planClient(graph, inputs.client, inputs.lock);
  return { graph, index, model, table: buildKitTable(graph, index, model) };
}

/** A use as a row says the same thing: a reference stays the same reference, a scalar keeps its kind. */
function sameUse(row: UseRow | undefined, use: Use | undefined): void {
  if (use === undefined) {
    expect(row).toBeUndefined();
    return;
  }
  expect(row).toBeDefined();
  if (isTypeRef(use)) {
    expect(row).toEqual(use.nullable ? { ref: use.id, nullable: true } : { ref: use.id });
  } else {
    expect("scalar" in row! ? row.scalar.k : undefined).toBe(use.scalar.kind);
    expect(Boolean(row!.nullable)).toBe(use.nullable);
  }
}

function checkOperation(row: OperationRow, contract: OperationContract, p: Planned): void {
  const { model, graph, index } = p;
  expect(row.key).toBe(contract.key);
  expect(row.operationId).toBe(contract.operationId);
  expect(row.method).toBe(contract.route.method);
  expect(row.path).toBe(contract.route.path);
  expect(row.kind).toBe(contract.kind);
  expect(row.sdk.path).toEqual(contract.names.ts ? [...contract.names.ts.path] : undefined);
  expect(row.sdk.pager).toEqual(contract.page?.symbols.ts ? [...contract.page.symbols.ts.path] : undefined);
  // The descriptor the TypeScript SDK emits for the operation, as plain JSON.
  const descriptor = descriptorOf(contract, graph, { index, target: "ts", transport: model.transport });
  expect(row.sdk.descriptor).toEqual(JSON.parse(JSON.stringify(descriptor)));

  // Inputs: one per field, in field order.
  expect(row.inputs.map((input) => input.id)).toEqual(contract.fields.map((field) => field.id));
  contract.fields.forEach((field, at) => {
    const input = row.inputs[at]!;
    expect(input.in).toBe(field.in);
    expect(input.wire).toBe(field.wire);
    expect(input.required).toBe(field.required);
    expect(input.role).toBe(field.role);
    expect(input.default).toEqual(field.default);
    expect(input.doc).toBe(field.doc);
    expect(input.deprecated).toBe(field.deprecated);
    expect(input.style).toEqual(field.style ? { style: field.style.style, explode: field.style.explode } : undefined);
    sameUse(input.type, field.type);
    const position = contract.cli.subject.indexOf(field.id);
    expect(input.position).toBe(position >= 0 ? position : undefined);
    expect(input.flag).toBe(position < 0 && field.symbols.cli ? `--${field.symbols.cli.name}` : undefined);
    expect(input.arg).toBe(field.symbols.mcp?.name ?? (field.in === "body" ? "body" : field.wire));
    expect(input.bodyPath).toEqual(field.in === "body" ? (field.id === "body" ? [] : [field.wire]) : undefined);
    const context = model.context.find((param) => param.fields.get(contract.key) === field.id);
    expect(input.context).toBe(context?.name);
  });

  expect(row.dispatch).toEqual(contract.dispatch ? JSON.parse(JSON.stringify(contract.dispatch)) : undefined);
  if (contract.body) {
    expect(row.body?.encoding).toBe(contract.body.encoding);
    expect(row.body?.required).toBe(contract.body.required);
    expect(row.body?.mode).toBe(contract.body.mode);
    sameUse(row.body?.type, contract.body.type);
  } else {
    expect(row.body).toBeUndefined();
  }

  const response = contract.response;
  // The table's one departure from the plan: a success declared with no content under a status other than 200
  // answers nothing, where the plan reads a GET's undeclared body as unknown.
  const success = index.op(contract.key).success;
  const nothing = response.kind === "json" && success?.empty === true && success.status !== 200;
  expect(row.response.kind).toBe(nothing ? "empty" : response.kind);
  sameUse(row.response.type, !nothing && (response.kind === "json" || response.kind === "jsonOrSse") ? response.type : undefined);
  sameUse(row.response.event, response.kind === "sse" || response.kind === "jsonOrSse" ? response.event : undefined);
  expect(row.response.status).toBe(contract.successStatus);
  expect(row.response.itemsPath).toEqual(contract.page ? [...contract.page.itemsPath] : undefined);
  sameUse(row.response.item, contract.page?.item);

  expect(row.page?.kind).toBe(contract.page?.scheme.kind);
  if (row.page?.limit) {
    expect(contract.page?.limit).toBeDefined();
    expect(row.page.limit).toBe(`${contract.page!.limit!.in}:${contract.page!.limit!.name}`);
  }

  expect(row.safety.class).toBe(contract.safety.class);
  expect(row.safety.reason).toBe(contract.safety.reason);
  expect(row.safety.confirm).toBe(confirmLevel(contract));
  expect(row.retry).toEqual({ class: contract.retry.class, statuses: [...contract.retry.statuses], respectRetryAfter: contract.retry.respectRetryAfter });
  expect(row.idempotency.header).toBe(contract.idempotency.header);
  expect(row.idempotency.mint).toBe(contract.idempotency.mint);
  expect(row.auth.required).toBe(contract.auth.required);
  expect(row.errors.map((error) => error.status)).toEqual(contract.errors.map((error) => error.status));

  expect(row.cli.path).toEqual([...contract.cli.group, contract.cli.command].filter((segment) => segment !== ""));
  expect(row.cli.aliases ?? []).toEqual((contract.names.cli?.aliases ?? []).map((alias) => [...alias]));
  expect(row.mcp.tool).toBe(contract.mcp.tool);
  expect(row.mcp.toolset).toBe(contract.resource[0] ?? "");
  // The resource the docs and the surface manifest name (manifest docs.resource), kept when it is not the toolset.
  const docsPath = contract.names.docs?.path;
  const resource = docsPath && docsPath.length >= 2 ? docsPath[0] : undefined;
  expect(row.mcp.resource).toBe(resource !== undefined && resource !== row.mcp.toolset ? resource : undefined);
  expect(row.mcp.title.length).toBeGreaterThan(0);
  expect(row.mcp.title.length).toBeLessThanOrEqual(TOOL_TITLE_MAX);
  expect(row.docs).toEqual({ anchor: contract.docs.anchor, page: [...contract.docs.page] });
  expect(row.prose).toEqual({ ...contract.prose });
  expect(row.deprecated).toEqual(contract.deprecation ? { ...contract.deprecation } : undefined);

  const links = model.links.get(contract.key);
  expect(row.links?.list).toBe(links?.list);
  expect(row.links?.get).toBe(links?.get);
  expect(row.links?.parent).toBe(links?.parent);
  expect(row.links?.feeds ?? []).toEqual((links?.feeds ?? []).map((feed) => ({ input: feed.field, from: feed.from, itemPath: [...feed.itemPath] })));
  expect(row.examples).toEqual(examplePurposesOf(contract).map((purpose) => exampleIdOf(contract, purpose)));
}

function checkTable(p: Planned): void {
  const { model, table, graph, index } = p;
  expect(table.format).toBe("lockstep.kit-table/2");
  expect(table.graph).toBe(model.graph);
  expect(table.goldenPath).toEqual([...model.goldenPath]);

  const identity = model.identity;
  expect(table.identity).toMatchObject({
    product: identity.product, slug: identity.slug, version: identity.version, apiVersion: graph.api.version, baseUrl: graph.api.baseUrl,
    envPrefix: identity.envPrefix, credentialEnv: identity.credentialEnv, extraCredentialEnv: { ...identity.extraCredentialEnv },
    baseUrlEnv: identity.baseUrlEnv, cliEnv: { ...identity.cliEnv }, bins: { ...identity.bins },
    userAgent: { cli: identity.userAgent.cli, mcp: identity.userAgent.mcp },
  });
  expect(table.identity.servers.map((server) => server.url)).toEqual(graph.api.servers.map((server) => server.url));

  expect(table.context.map((row) => [row.name, row.flag, row.env])).toEqual(model.context.map((param) => [param.name, param.flag, param.env]));

  // Operations: graph order, one row per contract.
  expect(table.operations.map((row) => row.key)).toEqual([...model.operations.keys()]);
  for (const row of table.operations) checkOperation(row, model.operations.get(row.key as never)!, p);

  // Groups: the resource tree depth first, the root first, every operation listed once.
  expect(table.groups[0]!.path).toEqual([...(model.resources.symbols.cli?.path ?? model.resources.path)]);
  const grouped = table.groups.flatMap((group) => group.operations);
  expect(new Set(grouped).size).toBe(grouped.length);
  expect(new Set(grouped)).toEqual(new Set(model.operations.keys()));

  // Types: each decl once, in graph order, closed under reference, nothing no operation reaches.
  const ids = table.types.map((row) => row.id);
  expect(new Set(ids).size).toBe(ids.length);
  const present = new Set(ids);
  const order = [...graph.types.keys()];
  expect(ids).toEqual(order.filter((id) => present.has(id)));
  const byId = new Map(table.types.map((row) => [row.id, row] as const));
  const reached = new Set<string>();
  const stack = table.operations.flatMap(rowRefs);
  while (stack.length) {
    const id = stack.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    const row = byId.get(id);
    if (!row) expect.fail(`type ${id} is referenced and has no row`);
    stack.push(...refsOfShape(row.shape));
  }
  expect(reached).toEqual(present);
  for (const row of table.types) {
    const decl = index.type(row.id as TypeId);
    expect(row.shape.k).toBe(decl.shape.kind);
    if (decl.shape.kind === "object" && row.shape.k === "object") {
      expect(row.shape.fields.map((field) => field.wire)).toEqual(decl.shape.fields.map((field) => field.wire));
      decl.shape.fields.forEach((field, at) => sameUse((row.shape as Extract<ShapeRow, { k: "object" }>).fields[at]!.type, field.type));
    }
    expect(Boolean(row.recursive)).toBe(index.recursive(row.id as TypeId));
    expect(row.name).toBe(model.types.get(row.id as TypeId)?.names.ts?.name ?? decl.hint.authored ?? row.id);
  }
}

async function checkFilesRoundTrip(name: string, table: KitTable): Promise<void> {
  const dir = join(scratch, name);
  for (const [path, text] of Object.entries(tableKitFiles(table))) {
    // G6-09 (moved from mcp-catalog-size, whose code-mode catalog went with mcp.ts): a table file is one compact
    // JSON line, so its size grows with the API and not with a pretty-printer's line per key.
    expect(text.trimEnd().split("\n"), path).toHaveLength(1);
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  // A group file's plain copy (what readers that do not decode rows see, bench/gates/pr7/kit.ts) says what the rows say.
  const views = Object.values(tableFiles(table).groups).flatMap((text) => (JSON.parse(text) as Partial<TableGroupFile>).operations ?? []);
  expect(views).toHaveLength(table.operations.length);
  const rowOf = new Map(table.operations.map((row) => [row.key, row] as const));
  for (const view of views) {
    const row = rowOf.get(view.key)!;
    expect(view).toEqual({ key: row.key, mcp: { tool: row.mcp.tool }, inputs: row.inputs.map((input) => ({ in: input.in, wire: input.wire, arg: input.arg })) });
  }
  const fromFiles = tableFromFiles(join(dir, TABLE_DIR));
  const memory = tableFromMemory(table);
  expect(fromFiles.identity).toEqual(table.identity);
  expect(fromFiles.groups).toEqual(table.groups);
  const all: OperationRow[] = [];
  for await (const row of fromFiles.all()) all.push(row);
  expect(all).toEqual(table.operations);
  for (const row of table.operations) {
    expect(await fromFiles.operation(row.key)).toEqual(row);
    if (row.cli.path.length) expect(await fromFiles.byCliPath(row.cli.path)).toEqual(await memory.byCliPath(row.cli.path));
    expect(await fromFiles.byTool(row.mcp.tool)).toEqual(await memory.byTool(row.mcp.tool));
  }
  for (const row of table.types) expect(await fromFiles.type(row.id)).toEqual(row);
}

describe("kit table on Harbor", () => {
  const p = planned(join(ROOT, "examples/harbor/openapi.yaml"));

  it("equals the model field by field", () => {
    checkTable(p);
  });

  it("finds no context parameter on Harbor", () => {
    expect(p.model.context).toEqual([]);
    expect(p.table.context).toEqual([]);
  });

  it("links an item get to its list by the exact collection path", () => {
    const get = p.table.operations.find((row) => row.key === "GET /v1/customers/{id}")!;
    expect(get.links?.list).toBe("GET /v1/customers");
    expect(get.links?.feeds).toEqual([{ input: "path:id", from: "GET /v1/customers", itemPath: ["id"] }]);
  });

  it("names a nested resource beside its toolset, so --toolsets can take the name the docs use", () => {
    const items = p.table.operations.find((row) => row.key === "GET /v1/orders/{id}/items")!;
    expect(items.mcp).toMatchObject({ toolset: "orders", resource: "ordersItems" });
    const orders = p.table.operations.find((row) => row.key === "GET /v1/orders")!;
    expect(orders.mcp.toolset).toBe("orders");
    expect(orders.mcp.resource).toBeUndefined();
  });

  it("round-trips through its files", async () => {
    await checkFilesRoundTrip("harbor", p.table);
  });
});

describe("kit table on Adyen Checkout", () => {
  const p = planned(join(ROOT, "corpus/raw/adyen-checkout.json"));

  it("equals the model field by field", () => {
    checkTable(p);
  });

  it("finds merchantAccount as a context parameter", () => {
    const names = p.model.context.map((param) => param.name);
    expect(names).toContain("merchant-account");
    const param = p.model.context.find((entry) => entry.name === "merchant-account")!;
    expect(param.flag).toBe("--merchant-account");
    expect(param.env).toBe(`${p.model.identity.envPrefix}_MERCHANT_ACCOUNT`);
    expect(param.share).toBeGreaterThanOrEqual(0.25);
  });

  it("asks for consent on every money and destructive operation, and for nothing else", () => {
    for (const row of p.table.operations) {
      if (row.safety.class === "read" || row.safety.class === "write") expect(row.safety.confirm).toBe("none");
      else expect(["yes", "typed"]).toContain(row.safety.confirm);
    }
    expect(p.table.operations.some((row) => row.safety.class === "money")).toBe(true);
  });

  it("round-trips through its files, the shared types once", async () => {
    await checkFilesRoundTrip("adyen", p.table);
    const files = tableFiles(p.table);
    expect(files.groups["shared.json"]).toBeDefined();
    // readKitTable lists each file's types in turn: a type in two files would show twice.
    const ids = readKitTable((file) => (file === TABLE_INDEX_FILE ? files.root : files.groups[file]!)).types.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(p.table.types.map((row) => row.id)));
  });
});

/**
 * The gate specs the bench pins, when its cache is on this machine (BENCH_CACHE, as test/emit-py.test.ts reads it):
 * the same field by field check on Hetzner Cloud, GitHub and Stripe. Absent cache: these are not collected.
 */
const PINNED = [
  { name: "hetzner-cloud", file: "specs/772d662e1336ea01925ba30381f47d5c0e23265767dcf9399983aba3dada082a.json" },
  { name: "github", file: "specs/f7a3de68869181d34b232d88840d31f8157ade45cad1746eaab90cd3c801b31c.json" },
  { name: "stripe", file: "specs/27e7f9681bfe4423708023338fd14096600581718fc2e15efd0d946d6a522c25.json" },
].flatMap((entry) => {
  const path = process.env.BENCH_CACHE ? join(process.env.BENCH_CACHE, entry.file) : undefined;
  return path && existsSync(path) ? [[entry.name, path] as const] : [];
});

/**
 * G7-14: GitHub's table and MCP entry at most 3 MB. The entry (agent/mcp-server.ts, bin/<name>-mcp.mjs) is about
 * 5 KB, so the table alone keeps 50 KB under the line.
 */
const TABLE_BYTES_MAX: Readonly<Record<string, number>> = { github: 2_950_000 };

describe.each(PINNED)("kit table on pinned %s", (name, spec) => {
  it("equals the model field by field and round-trips through its files", async () => {
    const p = planned(spec);
    checkTable(p);
    await checkFilesRoundTrip(name, p.table);
    const max = TABLE_BYTES_MAX[name];
    if (max !== undefined) {
      const bytes = Object.values(tableKitFiles(p.table)).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
      expect(bytes).toBeLessThanOrEqual(max);
    }
  }, 600_000);
});

describe("packed table files", () => {
  /** Packs values as one file's roots and reads every root back. */
  const roundTrip = (values: unknown[]): unknown[] => {
    const packed = packFiles([[values]]);
    const file = packed.files[0]!;
    const unpacker = new Unpacker(packed.keys, file, "test.json");
    return file.roots[0]!.map((token) => unpacker.read(token));
  };

  it("read back as JSON.parse reads the values written as JSON", () => {
    const shared = { k: "string", format: "date-time" };
    const values: unknown[] = [
      { id: "x", doc: "", nested: [[], {}, [[0, 1, -2.5, 1e21, 2 ** 40, 0.1]], null, true, false], shared, again: shared },
      ["\u{1F600} smile", "\u{1F600} smirk", "\u{1F600}", "", "a".repeat(120) + "b", "a".repeat(120) + "c", "\u00fc", "\u0000\n\"\\"],
      { skipped: undefined, kept: [undefined, Number.NaN, Number.POSITIVE_INFINITY], fn: () => 1 },
      JSON.parse('{"__proto__": {"polluted": true}, "a": 1}'),
      [shared, shared, [shared], { same: [shared] }, { same: [shared] }],
      "a root string",
      7,
      null,
    ];
    const back = roundTrip(values);
    expect(back).toStrictEqual(JSON.parse(JSON.stringify(values)));
    expect(Object.getPrototypeOf(back[3])).toBe(Object.prototype);
    expect(Object.keys(back[3] as object)).toEqual(["__proto__", "a"]);
  });

  it("gives every read its own objects, so a caller that changes one row changes no other", () => {
    const shared = { list: [1, 2] };
    const [first, second] = roundTrip([{ x: shared }, { y: shared }]) as [{ x: typeof shared }, { y: typeof shared }];
    first.x.list.push(3);
    expect(second.y.list).toEqual([1, 2]);
  });

  it("refuses a token or a file that does not decode, naming the file", () => {
    const keys = [["id"]];
    const read = (token: string, strings: unknown[] = ["#id"], values: unknown[] = []): unknown => new Unpacker(keys, { strings, values }, "group.json").read(token);
    const object = PACK_DIGITS[PACK_OBJECT]!;
    const array = PACK_DIGITS[PACK_ARRAY]!;
    const firstValue = packNumber(PACK_REF + 1);
    expect(() => read(`${object}A!`)).toThrow(/^group\.json: a token has a character that is not a digit/);
    expect(() => read(`${object}g`)).toThrow(/^group\.json: a token ends inside a number/);
    expect(() => read(`${object}A${packNumber(PACK_REF)}A`)).toThrow(/^group\.json: a token goes on past its value/);
    expect(() => read(`${object}B${packNumber(PACK_REF)}`)).toThrow(/^group\.json: an object names a key list index\.json does not have/);
    expect(() => read(`${array}${packNumber(40)}AAA`)).toThrow(/^group\.json: an array is longer than its token/);
    expect(() => read(firstValue)).toThrow(/^group\.json: a reference points past the file's values/);
    expect(() => read(firstValue, ["#id"], [firstValue])).toThrow(/^group\.json: a packed value contains itself/);
    expect(() => read(firstValue, ["#id"], [{}])).toThrow(/^group\.json: a packed value is neither a number nor a token/);
    expect(() => read("A", ["$id"])).toThrow(/^group\.json: a packed string keeps 1 characters of one 0 long/);
  });

  it("refuses a group file whose rows are not where index.json says", () => {
    const { table } = planned(join(ROOT, "examples/harbor/openapi.yaml"));
    const files = tableFiles(table);
    const [name, text] = Object.entries(files.groups).find(([, json]) => ((JSON.parse(json) as Partial<TableGroupFile>).rows ?? []).length > 1)!;
    const group = JSON.parse(text) as TableGroupFile;
    group.rows = [group.rows[1]!, group.rows[0]!, ...group.rows.slice(2)];
    const swapped: Record<string, string> = { ...files.groups, [name]: JSON.stringify(group), [TABLE_INDEX_FILE]: files.root };
    expect(() => readKitTable((file) => swapped[file]!)).toThrow(new RegExp(`^${name.replace(".", "\\.")}: row 0 is`));
  });
});

describe("confirmLevel and tool titles", () => {
  const route = (path: string) => ({ method: "delete" as const, path });
  it("asks for nothing on reads and writes, a typed name on a whole collection, a yes otherwise", () => {
    expect(confirmLevel({ safety: { class: "read", reason: "" }, route: route("/v1/x") })).toBe("none");
    expect(confirmLevel({ safety: { class: "write", reason: "" }, route: route("/v1/x") })).toBe("none");
    expect(confirmLevel({ safety: { class: "destructive", reason: "" }, route: route("/v1/x") })).toBe("typed");
    expect(confirmLevel({ safety: { class: "destructive", reason: "" }, route: route("/v1/x/{id}") })).toBe("yes");
    expect(confirmLevel({ safety: { class: "money", reason: "" }, route: route("/v1/refunds") })).toBe("yes");
    // A required body or query input names what the call acts on, so it is not a whole collection.
    const type = { scalar: { kind: "string" as const }, nullable: false, origin: "" as never };
    expect(confirmLevel({ safety: { class: "destructive", reason: "" }, route: route("/v1/x"), body: { encoding: "json", required: true, type, mode: "fields" } })).toBe("yes");
    expect(confirmLevel({ safety: { class: "destructive", reason: "" }, route: route("/v1/x"), fields: [{ id: "query:ids", in: "query", wire: "ids", type, required: true, symbols: {} as never }] })).toBe("yes");
    expect(confirmLevel({ safety: { class: "destructive", reason: "" }, route: route("/v1/x"), fields: [{ id: "query:ids", in: "query", wire: "ids", type, required: false, symbols: {} as never }] })).toBe("typed");
  });

  it("gives unique titles of at most 80 characters", () => {
    const { model } = planned(join(ROOT, "corpus/raw/adyen-checkout.json"));
    const titles = [...toolTitles(model.operations.values()).values()];
    expect(new Set(titles.map((title) => title.toLowerCase())).size).toBe(titles.length);
    for (const title of titles) expect(title.length).toBeLessThanOrEqual(TOOL_TITLE_MAX);
  });
});

describe("type-level seams", () => {
  it("projects every Shape and Scalar kind and every variant key", () => {
    expectTypeOf<ShapeKindsMatch>().toEqualTypeOf<true>();
    expectTypeOf<ScalarKindsMatch>().toEqualTypeOf<true>();
    // Each row key KEY_MAP names exists on that row variant (the graph side is checked where KEY_MAP is declared).
    type RowKeys<K extends ShapeRow["k"]> = keyof Extract<ShapeRow, { k: K }>;
    type Named<K extends keyof typeof KEY_MAP.shape> = (typeof KEY_MAP.shape)[K][keyof (typeof KEY_MAP.shape)[K]] extends readonly (infer N)[] ? N : never;
    expectTypeOf<Named<"object">>().toMatchTypeOf<RowKeys<"object">>();
    expectTypeOf<Named<"map">>().toMatchTypeOf<RowKeys<"map">>();
    expectTypeOf<Named<"array">>().toMatchTypeOf<RowKeys<"array">>();
    expectTypeOf<Named<"tuple">>().toMatchTypeOf<RowKeys<"tuple">>();
    expectTypeOf<Named<"enum">>().toMatchTypeOf<RowKeys<"enum">>();
    expectTypeOf<Named<"union">>().toMatchTypeOf<RowKeys<"union">>();
    expectTypeOf<Named<"scalar">>().toMatchTypeOf<RowKeys<"scalar">>();
    expectTypeOf<Named<"alias">>().toMatchTypeOf<RowKeys<"alias">>();
    expect(Object.keys(KEY_MAP.shape).sort()).toEqual(["alias", "array", "enum", "map", "object", "scalar", "tuple", "union"]);
  });

  it("fits PR 6's descriptor into the row and wirekit's CallArgs into SdkCallInput", () => {
    expectTypeOf<OperationDescriptorData>().toMatchTypeOf<SdkDescriptorRow>();
    expectTypeOf<SdkCallInput>().toEqualTypeOf<CallArgs>();
  });
});

describe("a discriminator the table cannot follow to every member", () => {
  // GitHub POST /repos/{owner}/{repo}/check-runs: `discriminator: {propertyName: status}` over two inline arms and no
  // mapping, so no tag value names a member. Followed as a tag, it refused every body, with or without a status.
  const spec = join(scratch, "inline-tag-union.yaml");
  writeFileSync(spec, [
    "openapi: 3.0.3",
    "info: {title: Checks, version: '1'}",
    "servers: [{url: 'https://api.example.com'}]",
    "paths:",
    "  /check-runs:",
    "    post:",
    "      operationId: createCheckRun",
    "      requestBody:",
    "        required: true",
    "        content:",
    "          application/json:",
    "            schema:",
    "              type: object",
    "              properties:",
    "                name: {type: string}",
    "                status: {type: string, enum: [queued, in_progress, completed]}",
    "                conclusion: {type: string}",
    "              required: [name]",
    "              discriminator: {propertyName: status}",
    "              oneOf:",
    "                - properties: {status: {enum: [completed]}}",
    "                  required: [status, conclusion]",
    "                - properties: {status: {enum: [queued, in_progress]}}",
    "      responses:",
    "        '201': {description: created, content: {application/json: {schema: {type: object}}}}",
    "  /pets:",
    "    post:",
    "      operationId: addPet",
    "      requestBody:",
    "        required: true",
    "        content:",
    "          application/json:",
    "            schema:",
    "              oneOf: [{$ref: '#/components/schemas/Cat'}, {$ref: '#/components/schemas/Dog'}]",
    "              discriminator: {propertyName: kind, mapping: {cat: '#/components/schemas/Cat', dog: '#/components/schemas/Dog'}}",
    "      responses:",
    "        '201': {description: created, content: {application/json: {schema: {type: object}}}}",
    "components:",
    "  schemas:",
    "    Cat: {type: object, required: [kind], properties: {kind: {type: string}, meow: {type: boolean}}}",
    "    Dog: {type: object, required: [kind], properties: {kind: {type: string}, bark: {type: boolean}}}",
    "",
  ].join("\n"));
  const { table } = planned(spec);
  const types = typeLookup(table.types);
  const bodyOf = (key: string): UseRow => table.operations.find((row) => row.key === key)!.body!.type;
  const holds = (value: unknown, use: UseRow): boolean => validateValue(value, use, types, { direction: "request" }).length === 0;
  const tagsOf = (use: UseRow): unknown[] => {
    const seen: unknown[] = [];
    const visit = (row: ShapeRow): void => {
      if ((row.k === "union" || row.k === "object") && row.discriminator) seen.push(row.discriminator);
      if (row.k === "union") for (const variant of row.variants) if ("ref" in variant) visit(resolveUse(variant, types).shape);
    };
    visit(resolveUse(use, types).shape);
    return seen;
  };

  it("is left out, so a body any member holds is sent", () => {
    const body = bodyOf("POST /check-runs");
    expect(tagsOf(body)).toEqual([]);
    expect(holds({ name: "lint" }, body)).toBe(true);
    expect(holds({ name: "lint", status: "in_progress" }, body)).toBe(true);
    expect(holds({ name: "lint", status: "completed", conclusion: "success" }, body)).toBe(true);
  });

  it("is kept when its mapping names every member", () => {
    const body = bodyOf("POST /pets");
    expect(tagsOf(body)).toEqual([{ property: "kind", mapping: { cat: "c:Cat", dog: "c:Dog" } }]);
    expect(holds({ kind: "cat", meow: true }, body)).toBe(true);
    expect(holds({ kind: "fish" }, body)).toBe(false);
  });
});

describe("a success the spec declares with no content", () => {
  // GitHub GET /repos/{owner}/{repo}/dependency-graph/sbom/fetch-report/{sbom_uuid}: a 302 to the report, or a 202
  // with no content while it is still being made. The row said json of unknown, so the MCP result was `{}`.
  const spec = join(scratch, "no-content.yaml");
  writeFileSync(spec, [
    "openapi: 3.0.3",
    "info: {title: Reports, version: '1'}",
    "servers: [{url: 'https://api.example.com'}]",
    "paths:",
    "  /reports/{id}:",
    "    get:",
    "      operationId: fetchReport",
    "      parameters: [{name: id, in: path, required: true, schema: {type: string}}]",
    "      responses:",
    "        '302': {description: the report, headers: {Location: {schema: {type: string}}}}",
    "        '202': {description: still being made, no content is returned}",
    "  /health:",
    "    get:",
    "      operationId: health",
    "      responses:",
    "        '200': {description: ok}",
    "",
  ].join("\n"));
  const p = planned(spec);
  const rowOf = (key: string): OperationRow => p.table.operations.find((row) => row.key === key)!;

  it("is an empty row under a 202, and a read of unknown under a 200", () => {
    expect(rowOf("GET /reports/{id}").response).toEqual({ kind: "empty", status: 202 });
    const health = rowOf("GET /health").response;
    expect(health.kind).toBe("json");
    expect(health.status).toBe(200);
    expect(health.type).toBeDefined();
    checkTable(p);
  });
});
