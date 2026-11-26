import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import type { Contract } from "../src/contract/types.js";
import type { OperationKey } from "../src/match/key.js";
import { STANDIN_INVALID_HEADER, standInTarget, type StandInTarget } from "../src/targets/standin.js";
import { faultSteps } from "../src/targets/standin/faults.js";
import { violationStatus } from "../src/targets/standin/respond.js";
import { validateScript } from "../src/wirekit/script.js";
import { http, rig, type Rig } from "./fixtures/standin/support.js";

// The stand-in through the real proxy: every request below crosses a socket to a kernel recording
// server whose responder is the proxy session, which hands the request to the stand-in target.

const harbor = openContract("examples/harbor/openapi.yaml");
const depot = openContract("test/fixtures/standin/depot.yaml");
const broken = openContract("test/fixtures/standin/broken.yaml");

const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function start(contract: Contract, options: Parameters<typeof standInTarget>[1] = {}): Promise<{ made: Rig; target: StandInTarget }> {
  const target = standInTarget(contract, options);
  const made = await rig(contract, target);
  closers.push(() => made.close());
  return { made, target };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Json = Record<string, unknown>;

describe("the target", () => {
  it("is deterministic, writable, blames itself and is healthy", async () => {
    const target = standInTarget(harbor, { faults: [{ kind: "reset", times: 1 }] });
    expect(target.deterministic).toBe(true);
    expect(target.writable).toBe(true);
    expect(target.responseBlame).toBe("standin");
    expect(target.spec).toEqual({ kind: "stand-in", faults: [{ kind: "reset", times: 1 }] });
    const health = await target.health();
    expect(health.ok).toBe(true);
    expect(health.detail).toContain("4 resources, 12 records");
    await target.close();
  });
});

describe("Harbor through the proxy", () => {
  it("lists three seeded customers, each with its own id, and gets one of them", async () => {
    const { made, target } = await start(harbor);
    const list = await http(made, "GET", "/v1/customers");
    expect(list.reply.status).toBe(200);
    const rows = list.reply.json as Json[];
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
    expect(list.records).toHaveLength(1);
    expect(list.records[0]!.admitted).toBe(true);
    const one = await http(made, "GET", `/v1/customers/${String(rows[1]!.id)}`);
    expect(one.reply.status).toBe(200);
    expect(one.reply.json).toEqual(rows[1]);
    expect(target.stats().invalid).toBe(0);
  });

  it("create, get, list, update: what one subject created every subject sees", async () => {
    const { made, target } = await start(harbor);
    const other = await rig(harbor, target, "python");
    closers.push(() => other.close());
    const created = await http(made, "POST", "/v1/customers", { body: { email: "ada@example.com", name: "Ada", phone: "+1 555 0100" } });
    expect(created.reply.status).toBe(201);
    const customer = created.reply.json as Json;
    expect(customer).toMatchObject({ email: "ada@example.com", name: "Ada", phone: "+1 555 0100" });
    expect(typeof customer.id).toBe("string");

    const got = await http(other, "GET", `/v1/customers/${String(customer.id)}`);
    expect(got.reply.status).toBe(200);
    expect(got.reply.json).toEqual(customer);
    const list = await http(other, "GET", "/v1/customers");
    const rows = list.reply.json as Json[];
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.id === customer.id)).toEqual([customer]);

    const updated = await http(made, "PATCH", `/v1/customers/${String(customer.id)}`, { body: { email: "ada@example.com", name: "Ada Lovelace" } });
    expect(updated.reply.status).toBe(200);
    expect(updated.reply.json).toEqual({ ...customer, name: "Ada Lovelace" });
    const again = await http(other, "GET", `/v1/customers/${String(customer.id)}`);
    expect(again.reply.json).toEqual({ ...customer, name: "Ada Lovelace" });
    expect(target.stats()).toMatchObject({ invalid: 0, partial: 0 });
  });

  it("a record created under a parent shows under that parent only; a seed shows under every parent", async () => {
    const { made } = await start(harbor);
    const orders = ((await http(made, "GET", "/v1/orders")).reply.json as { data: Json[] }).data;
    const [first, second] = [String(orders[0]!.id), String(orders[1]!.id)];
    const before = ((await http(made, "GET", `/v1/orders/${second}/items`)).reply.json as unknown[]).length;
    const item = await http(made, "POST", `/v1/orders/${first}/items`, { body: { sku: "sku_9", quantity: 2 } });
    expect(item.reply.status).toBe(201);
    expect(item.reply.json).toMatchObject({ sku: "sku_9", quantity: 2 });
    const under = (await http(made, "GET", `/v1/orders/${first}/items`)).reply.json as Json[];
    expect(under.some((row) => row.id === (item.reply.json as Json).id)).toBe(true);
    const elsewhere = (await http(made, "GET", `/v1/orders/${second}/items`)).reply.json as Json[];
    expect(elsewhere).toHaveLength(before);
    expect(elsewhere.some((row) => row.id === (item.reply.json as Json).id)).toBe(false);
  });

  it("a request that breaks the contract gets a 4xx, never a 500, and changes nothing", async () => {
    const { made, target } = await start(harbor);
    const missing = await http(made, "POST", "/v1/customers", { body: { name: "No email" } });
    expect(missing.reply.status).toBe(400);
    expect(String((missing.reply.json as Json).message)).toContain("email");
    const wrongType = await http(made, "POST", "/v1/customers", { body: { email: "a@example.com", name: 7 } });
    expect(wrongType.reply.status).toBe(400);
    const notJson = await http(made, "POST", "/v1/customers", { raw: "{not json" });
    expect(notJson.reply.status).toBe(400);
    const noBody = await http(made, "POST", "/v1/customers");
    expect(noBody.reply.status).toBe(400);
    const badQuery = await http(made, "GET", "/v1/orders?limit=many");
    expect(badQuery.reply.status).toBe(400);
    expect(((await http(made, "GET", "/v1/customers")).reply.json as unknown[]).length).toBe(3);
    // Harbor declares no 4xx for these operations: the status is counted as undeclared, not as a broken answer.
    expect(target.stats()).toMatchObject({ invalid: 0, rejected: 5, undeclaredStatus: 5 });
  });

  it("an unknown id is a 404, an unknown path a 404, a wrong method a 405, a missing credential a 401", async () => {
    const { made } = await start(harbor);
    expect((await http(made, "GET", "/v1/customers/nobody")).reply.status).toBe(404);
    expect((await http(made, "PATCH", "/v1/customers/nobody", { body: { email: "a@example.com", name: "A" } })).reply.status).toBe(404);
    expect((await http(made, "GET", "/v1/nothing")).reply.status).toBe(404);
    const wrong = await http(made, "DELETE", "/v1/customers");
    expect(wrong.reply.status).toBe(405);
    expect(wrong.reply.headers.get("allow")).toContain("GET");
    expect((await http(made, "GET", "/v1/customers", { auth: false })).reply.status).toBe(401);
  });
});

describe("the fixture depot through the proxy", () => {
  it("create, delete, gone: a delete round trip, with ids that are UUIDs", async () => {
    const { made, target } = await start(depot);
    const seeds = ((await http(made, "GET", "/widgets")).reply.json as { data: Json[] }).data;
    expect(seeds).toHaveLength(3);
    for (const seed of seeds) expect(String(seed.id)).toMatch(UUID);
    const created = await http(made, "POST", "/widgets", { body: { name: "bolt", color: "blue", secret: "s3cret" } });
    expect(created.reply.status).toBe(201);
    const widget = created.reply.json as Json;
    expect(String(widget.id)).toMatch(UUID);
    expect(seeds.map((seed) => seed.id)).not.toContain(widget.id);
    expect(widget).toMatchObject({ name: "bolt", color: "blue" });
    // writeOnly: the record keeps it, a response never shows it.
    expect(widget).not.toHaveProperty("secret");
    expect(created.reply.headers.get("location")).toBe(`/api/widgets/${String(widget.id)}`);

    expect((await http(made, "GET", `/widgets/${String(widget.id)}`)).reply.json).toEqual(widget);
    const removed = await http(made, "DELETE", `/widgets/${String(widget.id)}`);
    expect(removed.reply.status).toBe(204);
    expect(removed.reply.text).toBe("");
    const gone = await http(made, "GET", `/widgets/${String(widget.id)}`);
    expect(gone.reply.status).toBe(404);
    expect(Object.keys(gone.reply.json as Json).sort()).toEqual(["code", "message"]);
    expect((await http(made, "DELETE", `/widgets/${String(widget.id)}`)).reply.status).toBe(404);
    const after = ((await http(made, "GET", "/widgets")).reply.json as { data: Json[] }).data;
    expect(after.map((row) => row.id)).toEqual(seeds.map((seed) => seed.id));
    expect(target.stats().invalid).toBe(0);
  });

  it("answers the lowest declared 4xx in the operation's error shape", async () => {
    const { made, target } = await start(depot);
    // createWidget declares 401, 409 and 422: no 400, so 422.
    const unknownField = await http(made, "POST", "/widgets", { body: { name: "bolt", color: "blue", size: 3 } });
    expect(unknownField.reply.status).toBe(422);
    expect(Object.keys(unknownField.reply.json as Json).sort()).toEqual(["code", "message"]);
    expect(String((unknownField.reply.json as Json).message)).toContain("additionalProperties");
    const badEnum = await http(made, "POST", "/widgets", { body: { name: "bolt", color: "green" } });
    expect(badEnum.reply.status).toBe(422);
    // updateWidget declares 400 and 404.
    const id = String(((await http(made, "GET", "/widgets")).reply.json as { data: Json[] }).data[0]!.id);
    expect((await http(made, "PATCH", `/widgets/${id}`, { body: { name: "" } })).reply.status).toBe(400);
    // The path id is declared a UUID: text that is not one breaks the contract before any lookup.
    expect((await http(made, "PATCH", "/widgets/not-a-uuid", { body: { name: "x" } })).reply.status).toBe(400);
    // listWidgets declares only 401.
    expect((await http(made, "GET", "/widgets", { auth: false })).reply.status).toBe(401);
    expect(target.stats()).toMatchObject({ invalid: 0, undeclaredStatus: 0 });
    expect(violationStatus(depot.operation("POST /widgets" as OperationKey)!)).toBe(422);
    expect(violationStatus(depot.operation("PATCH /widgets/{widget_id}" as OperationKey)!)).toBe(400);
    expect(violationStatus(depot.operation("POST /pallets" as OperationKey)!)).toBe(400);
  });

  it("ids honor a pattern and an integer type, through an envelope", async () => {
    const { made } = await start(depot);
    const crates = ((await http(made, "GET", "/crates")).reply.json as { data: Json[] }).data;
    expect(crates).toHaveLength(3);
    for (const crate of crates) expect(String(crate.id)).toMatch(/^crt_[a-z0-9]{8}$/);
    const created = await http(made, "POST", "/crates", { body: { label: "fragile" } });
    const crate = (created.reply.json as { data: Json }).data;
    expect(String(crate.id)).toMatch(/^crt_[a-z0-9]{8}$/);
    expect(crate.label).toBe("fragile");
    expect((await http(made, "GET", `/crates/${String(crate.id)}`)).reply.json).toEqual({ data: crate });
    // A request field the resource does not declare is not part of the record, also where the schema is open.
    const noted = ((await http(made, "POST", "/crates", { body: { label: "noted", note: "not a crate field" } })).reply.json as { data: Json }).data;
    expect(noted).not.toHaveProperty("note");
    // Two creates with the same body are two records.
    const twin = ((await http(made, "POST", "/crates", { body: { label: "noted" } })).reply.json as { data: Json }).data;
    expect(twin.id).not.toBe(noted.id);
    const pallet = (await http(made, "POST", "/pallets", { body: { weight: 40 } })).reply.json as Json;
    expect(Number.isInteger(pallet.id)).toBe(true);
    expect(pallet.weight).toBe(40);
  });

  it("a record created under one parent is not found under another", async () => {
    const { made } = await start(depot);
    const crates = ((await http(made, "GET", "/crates")).reply.json as { data: Json[] }).data.map((crate) => String(crate.id));
    const tag = (await http(made, "POST", `/crates/${crates[0]}/tags`, { body: { text: "heavy" } })).reply.json as Json;
    expect(tag.text).toBe("heavy");
    expect((await http(made, "GET", `/crates/${crates[0]}/tags/${String(tag.id)}`)).reply.json).toEqual(tag);
    expect((await http(made, "GET", `/crates/${crates[1]}/tags/${String(tag.id)}`)).reply.status).toBe(404);
  });

  it("a delete answers in its own shape: a bare true stays one, a receipt names the record and is not the record", async () => {
    const { made, target } = await start(depot);
    const crate = ((await http(made, "GET", "/crates")).reply.json as { data: Json[] }).data[0]!;
    const bare = await http(made, "DELETE", `/crates/${String(crate.id)}`);
    expect(bare.reply.status).toBe(200);
    expect(typeof bare.reply.json).toBe("boolean");
    expect(((await http(made, "GET", "/crates")).reply.json as { data: Json[] }).data).toHaveLength(2);
    const pallet = (await http(made, "POST", "/pallets", { body: { weight: 12 } })).reply.json as Json;
    const receipt = (await http(made, "DELETE", `/pallets/${String(pallet.id)}`)).reply.json as Json;
    expect(Object.keys(receipt).sort()).toEqual(["deleted", "id"]);
    expect(receipt.id).toBe(pallet.id);
    expect(target.stats().invalid).toBe(0);
  });

  it("an operation with no store behind it gets the contract's example answer", async () => {
    const { made, target } = await start(depot);
    const ping = await http(made, "POST", "/pallets/7/ping?zone=a");
    expect(ping.reply.status).toBe(200);
    // The required query parameter left out breaks the contract.
    expect((await http(made, "POST", "/pallets/7/ping")).reply.status).toBe(400);
    expect(typeof (ping.reply.json as Json).ok).toBe("boolean");
    expect(target.stats().invalid).toBe(0);
  });

  it("a declared query parameter that names a field filters the list", async () => {
    const { made } = await start(depot);
    await http(made, "POST", "/widgets", { body: { name: "a", color: "red" } });
    await http(made, "POST", "/widgets", { body: { name: "b", color: "blue" } });
    const all = ((await http(made, "GET", "/widgets")).reply.json as { data: Json[] }).data;
    const red = ((await http(made, "GET", "/widgets?color=red")).reply.json as { data: Json[] }).data;
    expect(red.length).toBeGreaterThan(0);
    expect(red).toEqual(all.filter((row) => row.color === "red"));
  });
});

describe("pagination", () => {
  it("the fixture's lists carry the three pagination facts the tests walk", () => {
    expect(depot.operation("GET /widgets" as OperationKey)!.node.pagination?.value).toMatchObject({ scheme: { kind: "cursor", nextPath: ["pagination", "next_cursor"] }, itemsPath: ["data"] });
    expect(depot.operation("GET /crates" as OperationKey)!.node.pagination?.value).toMatchObject({ scheme: { kind: "page", start: 1 }, itemsPath: ["data"] });
    expect(depot.operation("GET /pallets" as OperationKey)!.node.pagination?.value).toMatchObject({ scheme: { kind: "offset" }, itemsPath: ["items"] });
  });

  it("cursor style at a path below the root: every seeded and created widget exactly once", async () => {
    const { made, target } = await start(depot);
    const mine: string[] = [];
    for (const name of ["a", "b"]) mine.push(String(((await http(made, "POST", "/widgets", { body: { name, color: "red" } })).reply.json as Json).id));
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    for (let turn = 0; turn < 10; turn += 1) {
      const page = (await http(made, "GET", `/widgets?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).reply.json as { data: Json[]; pagination: { next_cursor?: string | null } };
      sizes.push(page.data.length);
      seen.push(...page.data.map((row) => String(row.id)));
      if (!page.pagination.next_cursor) break;
      cursor = page.pagination.next_cursor;
    }
    expect(sizes).toEqual([2, 2, 1]);
    expect(new Set(seen).size).toBe(5);
    for (const id of mine) expect(seen.filter((entry) => entry === id)).toHaveLength(1);
    expect(target.stats().invalid).toBe(0);
  });

  it("a total that fills the last page exactly ends there, with no empty page after it", async () => {
    const { made } = await start(depot);
    await http(made, "POST", "/widgets", { body: { name: "a", color: "red" } });
    const first = (await http(made, "GET", "/widgets?limit=2")).reply.json as { data: Json[]; pagination: { next_cursor?: string | null } };
    expect(first.data).toHaveLength(2);
    const second = (await http(made, "GET", `/widgets?limit=2&cursor=${encodeURIComponent(String(first.pagination.next_cursor))}`)).reply.json as { data: Json[]; pagination: { next_cursor?: string | null } };
    expect(second.data).toHaveLength(2);
    expect(second.pagination.next_cursor ?? null).toBeNull();
  });

  it("page style: pages numbered from 1 with a page count", async () => {
    const { made, target } = await start(depot);
    const created = String(((await http(made, "POST", "/crates", { body: { label: "x" } })).reply.json as { data: Json }).data.id);
    const seen: string[] = [];
    let pages = 0;
    for (let page = 1; page <= 10; page += 1) {
      const body = (await http(made, "GET", `/crates?page=${page}&per_page=3`)).reply.json as { data: Json[]; page: number; total_pages: number };
      expect(body.page).toBe(page);
      expect(body.total_pages).toBe(2);
      seen.push(...body.data.map((row) => String(row.id)));
      pages += 1;
      if (body.page >= body.total_pages) break;
    }
    expect(pages).toBe(2);
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
    expect(seen).toContain(created);
    expect(target.stats().invalid).toBe(0);
  });

  it("offset style: a total and every pallet once", async () => {
    const { made, target } = await start(depot);
    await http(made, "POST", "/pallets", { body: { weight: 9 } });
    const seen: number[] = [];
    for (let offset = 0; offset < 20; offset += 3) {
      const body = (await http(made, "GET", `/pallets?offset=${offset}&limit=3`)).reply.json as { items: Json[]; total: number };
      expect(body.total).toBe(4);
      seen.push(...body.items.map((row) => Number(row.id)));
      if (offset + 3 >= body.total) break;
    }
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
    expect(target.stats().invalid).toBe(0);
  });

  it("with no limit sent, the page size option decides", async () => {
    const { made } = await start(depot, { pageSize: 2 });
    const first = (await http(made, "GET", "/widgets")).reply.json as { data: Json[]; pagination: { next_cursor?: string | null } };
    expect(first.data).toHaveLength(2);
    expect(typeof first.pagination.next_cursor).toBe("string");
  });
});

describe("fault plans", () => {
  const list = "GET /widgets";

  it("429 with Retry-After once, then the stand-in's own answer", async () => {
    const { made, target } = await start(depot, { faults: [{ kind: "status", status: 429, times: 1, retryAfterS: 1 }] });
    made.session.begin("fault-429", target.faultScript(list));
    const first = await fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } });
    const second = await fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } });
    await first.text();
    const body = (await second.json()) as { data: unknown[] };
    const records = await made.session.end();
    expect(first.status).toBe(429);
    expect(first.headers.get("retry-after")).toBe("1");
    expect(second.status).toBe(200);
    expect(body.data).toHaveLength(3);
    expect(records.map((record) => record.exchange.response?.status)).toEqual([429, 200]);
    expect(records[0]!.exchange.stepId).toBe("fault:0:429");
    // The planted status never reached the stand-in.
    expect(target.stats().answers).toBe(1);
  });

  it("503 twice, then success; a fault for one operation leaves the others alone", async () => {
    const { made, target } = await start(depot, { faults: [{ kind: "status", status: 503, times: 2 }] });
    made.session.begin("fault-503", target.faultScript(list));
    const statuses: number[] = [];
    const other = await fetch(`${made.session.baseUrl}/crates`, { headers: { authorization: "Bearer t" } });
    await other.text();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } });
      await response.text();
      statuses.push(response.status);
    }
    await made.session.end();
    expect(other.status).toBe(200);
    expect(statuses).toEqual([503, 503, 200, 200]);
  });

  it("a timeout holds the request and drops the socket, once", async () => {
    const { made, target } = await start(depot, { faults: [{ kind: "timeout", ms: 120, times: 1 }] });
    made.session.begin("fault-timeout", target.faultScript());
    const started = Date.now();
    await expect(fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } })).rejects.toThrow();
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    const after = await fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } });
    await after.text();
    const records = await made.session.end();
    expect(after.status).toBe(200);
    expect(records[0]!.exchange.fault).toBe("hang");
    expect(records[0]!.exchange.response).toBeUndefined();
    expect(records[1]!.exchange.fault).toBeUndefined();
  });

  it("a reset drops the socket before any byte, twice, then success", async () => {
    const { made, target } = await start(depot, { faults: [{ kind: "reset", times: 2 }] });
    made.session.begin("fault-reset", target.faultScript(list));
    for (let attempt = 0; attempt < 2; attempt += 1) await expect(fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } })).rejects.toThrow();
    const after = await fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } });
    await after.text();
    const records = await made.session.end();
    expect(after.status).toBe(200);
    expect(records.map((record) => record.exchange.fault)).toEqual(["reset", "reset", undefined]);
  });

  it("a plan is served in the order written, and is a script the kernel accepts", async () => {
    const plan = [{ kind: "status", status: 429, times: 1, retryAfterS: 0 }, { kind: "status", status: 503, times: 1 }, { kind: "reset", times: 0 }] as const;
    const steps = faultSteps([...plan]);
    expect(steps.map((step) => step.id)).toEqual(["fault:0:429", "fault:1:503"]);
    expect(validateScript({ steps }).ok).toBe(true);
    const { made, target } = await start(depot, { faults: [...plan] });
    made.session.begin("fault-order", target.faultScript(list));
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(`${made.session.baseUrl}/widgets`, { headers: { authorization: "Bearer t" } });
      await response.text();
      statuses.push(response.status);
    }
    await made.session.end();
    expect(statuses).toEqual([429, 503, 200]);
    expect(standInTarget(depot).faultScript()).toBeUndefined();
  });
});

describe("an answer that fails its own schema", () => {
  it("is still sent, is marked on the wire, and is counted with the failing keyword", async () => {
    const { made, target } = await start(broken);
    const impossible = await http(made, "GET", "/impossible");
    expect(impossible.reply.status).toBe(200);
    expect(impossible.reply.headers.get(STANDIN_INVALID_HEADER)).toBe("1");
    const singles = await http(made, "GET", "/singles");
    expect(singles.reply.status).toBe(200);
    expect((singles.reply.json as { data: unknown[] }).data).toHaveLength(3);
    expect(singles.reply.headers.get(STANDIN_INVALID_HEADER)).toBe("1");
    expect(singles.records[0]!.exchange.response?.headers.some(([name]) => name === STANDIN_INVALID_HEADER)).toBe(true);
    const id = String(((singles.reply.json as { data: Json[] }).data)[0]!.id);
    const fine = await http(made, "GET", `/singles/${id}`);
    expect(fine.reply.headers.get(STANDIN_INVALID_HEADER)).toBeNull();
    expect(target.stats()).toMatchObject({ answers: 3, invalid: 2 });
    // An id that can take one value: one record, not three with the same id.
    expect((await http(made, "GET", "/onlies")).reply.json).toEqual([{ id: "only" }]);
    expect(target.failures().map((failure) => [failure.operationKey, failure.keyword])).toEqual([["GET /impossible", "generate"], ["GET /singles", "maxItems"]]);
    expect(target.failures()[1]!.schemaPointer).toContain("/maxItems");
  });
});

describe("determinism", () => {
  async function transcript(seed: number): Promise<string[]> {
    const { made } = await start(depot, { seed });
    const out: string[] = [];
    const say = async (method: string, path: string, body?: unknown): Promise<Json> => {
      const { reply } = await http(made, method, path, body === undefined ? {} : { body });
      out.push(`${reply.status} ${reply.headers.get("location") ?? ""} ${reply.text}`);
      return (reply.json ?? {}) as Json;
    };
    const widget = await say("POST", "/widgets", { name: "bolt", color: "blue" });
    await say("POST", "/widgets", { name: "nut", color: "red" });
    await say("GET", `/widgets/${String(widget.id)}`);
    const page = (await say("GET", "/widgets?limit=2")) as { pagination?: { next_cursor?: string } };
    await say("GET", `/widgets?limit=2&cursor=${encodeURIComponent(String(page.pagination?.next_cursor))}`);
    await say("PATCH", `/widgets/${String(widget.id)}`, { name: "bolt 2" });
    await say("POST", "/crates", { label: "x" });
    await say("GET", "/crates?page=1&per_page=2");
    await say("POST", "/widgets", { name: 3 });
    await say("DELETE", `/widgets/${String(widget.id)}`);
    await say("GET", `/widgets/${String(widget.id)}`);
    await say("GET", "/pallets");
    return out;
  }

  it("the same seed and the same requests give byte-equal answers; another seed gives other ids", async () => {
    const [first, second, third] = [await transcript(4), await transcript(4), await transcript(5)];
    expect(second).toEqual(first);
    expect(first).toHaveLength(12);
    expect(third[0]).not.toBe(first[0]);
  });
});

describe("imports", () => {
  it("the stand-in reads the contract, cases, the flow graph, targets types and the kernel, and nothing else", () => {
    const dir = "src/targets/standin";
    const files = ["src/targets/standin.ts", ...readdirSync(dir).map((name) => join(dir, name))];
    expect(files.map((file) => file.replace(/^src\/targets\//, "")).sort()).toEqual(["standin.ts", "standin/faults.ts", "standin/respond.ts", "standin/state.ts"]);
    const allowed = [
      /^src\/contract\/[a-z-]+\.js$/, /^src\/cases\/[a-z-]+\.js$/, /^src\/flows\/(graph|types)\.js$/, /^src\/targets\/types\.js$/, /^src\/targets\/standin\/[a-z-]+\.js$/,
      /^src\/(wirekit|match|findings|stats|suppress)\/[a-z-]+\.js$/,
      // Not kernel, and nothing a response is shaped from: the one isRecord of the tree.
      /^src\/source\/json\.js$/,
    ];
    const typeOnly = [/^src\/graph\/types\.js$/];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const imports = [...text.matchAll(/^(import|export)\s+(type\s+)?[^;]*?\sfrom\s+"([^"]+)";/gms)];
      expect(imports.length).toBeGreaterThan(0);
      for (const [, , type, specifier] of imports) {
        if (!specifier!.startsWith(".")) throw new Error(`${file} imports the package ${specifier}`);
        const resolved = join(file, "..", specifier!);
        const ok = allowed.some((pattern) => pattern.test(resolved)) || (type !== undefined && typeOnly.some((pattern) => pattern.test(resolved)));
        if (!ok) throw new Error(`${file} imports ${resolved}${type ? " (type)" : ""}, which the stand-in may not read`);
      }
      expect(text).not.toMatch(/legacy-emit|reference-values|\/ir\.js|serve\.js|src\/client|\.\.\/client|Math\.random|Date\.now|new Date\(/);
    }
  });
});
