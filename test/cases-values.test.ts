import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import type { ContractOperation } from "../src/contract/types.js";
import { caseScript } from "../src/cases/serialize.js";
import { callProblems, chosenMedia, createValuePool, generateCall, generateValue, MAX_TRIES } from "../src/cases/values.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { violations } from "./fixtures/cases/verify.js";

const contract = openContract("test/fixtures/cases/shop.yaml");
const op = (key: string): ContractOperation => {
  const found = contract.operation(key as never);
  if (!found) throw new Error(`no operation ${key}`);
  return found;
};
const bodySchema = (key: string) => chosenMedia(op(key))!.schema!;

describe("generateValue", () => {
  it("takes the example first, then the first enum value, then a value made from type and bounds, and says which is which", () => {
    const made = generateValue(bodySchema("POST /orders"), "required", 1, "request");
    if (!made.ok) throw new Error(made.reason);
    const value = made.value as Record<string, unknown>;
    expect(value.customer_id).toBe("cus_123");
    expect(value.currency).toBe("usd");
    expect(Number.isInteger(value.amount)).toBe(true);
    expect(value.amount as number).toBeGreaterThanOrEqual(1);
    expect(value.amount as number).toBeLessThanOrEqual(5000);
    expect(Object.keys(value).sort()).toEqual(["amount", "currency", "customer_id"]);
    expect(made.built.fromExample).toEqual(["/customer_id"]);
    expect([...made.built.invented].sort()).toEqual(["/amount", "/currency"]);
  });

  it("full adds the optional properties and never a readOnly one in a request", () => {
    const made = generateValue(bodySchema("POST /orders"), "full", 1, "request");
    if (!made.ok) throw new Error(made.reason);
    expect(Object.keys(made.value as object).sort()).toEqual(["amount", "currency", "customer_id", "note"]);
  });

  it("makes strings that hold their format and pattern", () => {
    const id = generateValue(op("GET /orders/{id}").params[0]!.schema, "required", 1, "request");
    expect(id.ok && id.value).toMatch(/^ord_[a-z0-9]{6}$/);
    const header = op("GET /orders").params.find((param) => param.decl.wire === "X-Request-Id")!;
    const uuid = generateValue(header.schema, "required", 7, "request");
    expect(uuid.ok && uuid.value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("picks the first discriminator mapping branch and can be told to take another", () => {
    const first = generateValue(bodySchema("POST /payments"), "required", 1, "request");
    expect(first.ok && first.value).toEqual({ kind: "card", number: "1111111111111111" });
    const second = generateValue(bodySchema("POST /payments"), "required", 1, "request", { rootBranch: 1 });
    if (!second.ok) throw new Error(second.reason);
    expect((second.value as Record<string, unknown>).kind).toBe("bank");
    expect(String((second.value as Record<string, unknown>).iban).length).toBeGreaterThanOrEqual(15);
  });

  it("is the same value for the same seed and another value for another seed", () => {
    const schema = bodySchema("POST /orders");
    expect(JSON.stringify(generateValue(schema, "full", 3, "request"))).toBe(JSON.stringify(generateValue(schema, "full", 3, "request")));
    const amounts = new Set([1, 2, 3, 4, 5, 6].map((seed) => {
      const made = generateValue(schema, "required", seed, "request");
      return made.ok ? (made.value as Record<string, unknown>).amount : undefined;
    }));
    expect(amounts.size).toBeGreaterThan(1);
  });

  it("refuses a schema no value can pass, with the pointer of the keyword and at most 8 tries", () => {
    const schema = bodySchema("POST /impossible");
    let asked = 0;
    const counting = { ...schema, validate: (value: unknown, direction: "request" | "response") => { asked += 1; return schema.validate(value, direction); } };
    const made = generateValue(counting, "full", 1, "request");
    expect(made.ok).toBe(false);
    if (made.ok) return;
    expect(made.pointer).toBe("#/paths/~1impossible/post/requestBody/content/application~1json/schema/properties/id/format");
    expect(made.reason).toContain("format at /id");
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThanOrEqual(MAX_TRIES);
  });

  it("boundary walks the numeric and length edges by seed and nothing else", () => {
    const schema = bodySchema("POST /orders");
    const seen = new Map<string, unknown>();
    for (let seed = 1; seed <= 4; seed += 1) {
      const made = generateValue(schema, "boundary", seed, "request");
      if (!made.ok) throw new Error(made.reason);
      const tag = made.tags?.[0] ?? "";
      const value = made.value as Record<string, unknown>;
      seen.set(tag, tag.endsWith("/amount") ? value.amount : String(value.note).length);
      expect(schema.validate(made.value, "request")).toEqual([]);
    }
    expect(Object.fromEntries(seen)).toEqual({
      "boundary:minimum:/amount": 1,
      "boundary:maximum:/amount": 5000,
      "boundary:minLength:/note": 2,
      "boundary:maxLength:/note": 20,
    });
  });
});

describe("generateCall", () => {
  it("required sends only what the contract requires; full sends every declared parameter", () => {
    const required = generateCall(op("GET /orders"), "required", 1);
    expect(required.ok && required.value).toEqual({ path: {}, query: {}, headers: {}, cookies: {} });
    const full = generateCall(op("GET /orders"), "full", 1);
    if (!full.ok) throw new Error(full.reason);
    expect(Object.keys(full.value.query).sort()).toEqual(["cursor", "filter", "ids", "limit", "tags"]);
    expect(Object.keys(full.value.headers)).toEqual(["X-Request-Id"]);
    expect(violations(contract, op("GET /orders"), full.value)).toEqual([]);
  });

  it("every ok call of every operation of the fixture holds, for 20 seeds and the four valid modes", () => {
    const broken: string[] = [];
    for (const key of contract.keys()) {
      for (const mode of ["examples", "required", "full", "boundary"] as const) {
        for (let seed = 1; seed <= 20; seed += 1) {
          const made = generateCall(op(key), mode, seed);
          if (!made.ok) {
            if (key !== "POST /impossible" && key !== "GET /strict-search") broken.push(`${key} ${mode} ${seed}: refused: ${made.reason}`);
            continue;
          }
          const found = violations(contract, op(key), made.value);
          if (found.length > 0) broken.push(`${key} ${mode} ${seed}: ${found[0]}`);
          if (callProblems(op(key), made.value).length > 0) broken.push(`${key} ${mode} ${seed}: callProblems disagrees`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it("puts an idempotency key in the call only when the operation declares the header and the mode sends optional headers", () => {
    const keyOf = (key: string, mode: "required" | "full" | "examples" | "boundary", seed = 1): string[] => {
      const made = generateCall(op(key), mode, seed);
      if (!made.ok) throw new Error(made.reason);
      return Object.keys(made.value.headers).filter((name) => /idempotency/i.test(name));
    };
    expect(keyOf("POST /orders", "required")).toEqual([]);
    expect(keyOf("POST /orders", "examples")).toEqual([]);
    expect(keyOf("POST /orders", "full")).toEqual(["Idempotency-Key"]);
    // The fixture's other writes declare no such header: no mode invents one.
    for (const key of ["POST /events", "POST /payments", "POST /tokens", "POST /uploads"]) {
      for (const mode of ["required", "full", "examples", "boundary"] as const) expect(keyOf(key, mode)).toEqual([]);
    }
  });

  it("a value that does not come back equal through its style is never sent: an optional parameter is left out, a required one refuses the call", () => {
    // pipeDelimited writes the separator as %7C and so does a pipe inside an item: ["a|b"] reads back as ["a", "b"].
    const optional = generateCall(op("GET /search"), "full", 1);
    if (!optional.ok) throw new Error(optional.reason);
    expect(Object.keys(optional.value.query)).toEqual(["q"]);
    expect(optional.built.invented).toEqual(["/query/q"]);
    const required = generateCall(op("GET /strict-search"), "required", 1);
    expect(required).toEqual({ ok: false, reason: "the query parameter \"flags\" decodes back to a different value", pointer: "#/paths/~1strict-search/get/parameters/0" });
  });

  it("refuses with the pointer when the body cannot be made", () => {
    const made = generateCall(op("POST /impossible"), "required", 1);
    expect(made).toMatchObject({ ok: false, pointer: "#/paths/~1impossible/post/requestBody/content/application~1json/schema/properties/id/format" });
  });

  it("negative plants exactly one fault and names it: a dropped required field, a wrong scalar type, an unknown field", () => {
    const kinds = new Map<string, string>();
    for (let seed = 1; seed <= 12; seed += 1) {
      const made = generateCall(op("POST /orders"), "negative", seed);
      if (!made.ok) throw new Error(made.reason);
      const where = made.tags!.find((tag) => tag.startsWith("negative:"))!.slice("negative:".length);
      const kind = made.tags!.find((tag) => tag.startsWith("negative-kind:"))!.slice("negative-kind:".length);
      kinds.set(kind, where);
      const problems = callProblems(op("POST /orders"), made.value);
      expect(problems.length).toBe(1);
      // Undo the plant by hand: the rest of the call is valid.
      const valid = generateCall(op("POST /orders"), "required", seed);
      if (!valid.ok) throw new Error(valid.reason);
      const field = where.split("/")[2]!;
      const body = made.value.body as Record<string, unknown>;
      const good = valid.value.body as Record<string, unknown>;
      for (const name of new Set([...Object.keys(body), ...Object.keys(good)])) {
        if (name === field) expect(body[name]).not.toEqual(good[name]);
        else expect(body[name]).toEqual(good[name]);
      }
    }
    expect([...kinds.keys()].sort()).toEqual(["drop-required", "unknown-field", "wrong-type"]);
    expect(kinds.get("unknown-field")).toBe("/body/lockstep_unknown_field");
  });

  it("negative on a read plants in a parameter, and refuses when there is nothing to break", () => {
    const made = generateCall(op("GET /orders"), "negative", 1);
    if (!made.ok) throw new Error(made.reason);
    expect(made.tags!.some((tag) => /^negative:\/query\//.test(tag))).toBe(true);
    expect(violations(contract, op("GET /orders"), made.value).length).toBeGreaterThan(0);
    const none = generateCall(op("DELETE /orders/{id}"), "negative", 1);
    expect(none).toMatchObject({ ok: false, pointer: "#/paths/~1orders~1{id}/delete" });
  });
});

describe("createValuePool", () => {
  let server: RecordingServer;
  beforeAll(async () => {
    server = await startRecordingServer();
  });
  afterAll(async () => {
    await server.close();
  });

  it("hands a path parameter the id a target returned for that resource, when the id passes the parameter's schema", async () => {
    const create = generateCall(op("POST /orders"), "required", 1);
    if (!create.ok) throw new Error(create.reason);
    const script = caseScript(op("POST /orders"), create.value, 1, { kind: "none" }, "/v1");
    if (!script.ok) throw new Error(script.reason);
    // The stand-in answer, with an id a real order would have.
    const body = script.value.steps[0]!.respond[0]!.body as { json: Record<string, unknown> };
    body.json.id = "ord_abc123";
    server.reset();
    server.load(script.value);
    const response = await fetch(`${server.url}/v1/orders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(create.value.body) });
    expect(response.status).toBe(201);
    await response.arrayBuffer();
    const pool = createValuePool(contract);
    const read = op("GET /orders/{id}");
    const want = { name: "id", schema: read.params[0]!.schema, resourceWords: ["orders"] };
    expect(pool.take(want)).toBeUndefined();
    pool.offer("POST /orders", server.exchanges()[0]!);
    expect(pool.take(want)).toBe("ord_abc123");
    expect(pool.take({ ...want, resourceWords: ["customers"] })).toBeUndefined();
    expect(pool.take({ name: "order_id", schema: read.params[0]!.schema, resourceWords: ["shipments"] })).toBe("ord_abc123");

    const made = generateCall(read, "required", 1, pool);
    if (!made.ok) throw new Error(made.reason);
    expect(made.value.path.id).toBe("ord_abc123");
    expect(made.built.fromPool).toEqual(["/path/id"]);
    expect(made.built.invented).toEqual([]);
  });

  it("does not hand out a value the parameter's schema rejects", async () => {
    const pool = createValuePool(contract);
    server.reset();
    server.load({ steps: [{ match: {}, respond: [{ status: 201, body: { json: { id: "not an order id", status: "open", amount: 1 } } }] }] });
    await (await fetch(`${server.url}/v1/orders`, { method: "POST", body: "{}" })).arrayBuffer();
    pool.offer("POST /orders", server.exchanges()[0]!);
    expect(pool.take({ name: "id", schema: op("GET /orders/{id}").params[0]!.schema, resourceWords: ["orders"] })).toBeUndefined();
  });
});
