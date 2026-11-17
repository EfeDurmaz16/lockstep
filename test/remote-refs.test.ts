import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { operationsOf } from "../src/ir.js";
import { parseOpenApi } from "../src/parse.js";
import { fetchRemoteRefs } from "../src/remote-refs.js";

const text = readFileSync(new URL("./fixtures/parse-fidelity/remote-ref.yaml", import.meta.url), "utf8");

const REMOTE: Record<string, string> = {
  "https://specs.example.test/paths/a.yaml": `
get:
  operationId: getA
  responses:
    "200":
      description: ok
      content:
        application/json:
          schema: { $ref: "../schemas.yaml#/A" }
`,
  "https://specs.example.test/schemas.yaml": `
A: { type: object, required: [id], properties: { id: { type: string }, b: { $ref: "#/B" } } }
B: { type: object, properties: { name: { type: string } } }
`,
};

function fakeFetch(seen: string[]): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    seen.push(url);
    const body = REMOTE[url];
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;
}

describe("remote $ref", () => {
  it("names a path item and a schema behind an unfetched URL instead of dropping them", () => {
    const ir = parseOpenApi("remote-ref.yaml", text);
    expect(operationsOf(ir).map((op) => op.id)).toEqual(["getB"]);
    expect(ir.omitted).toMatchObject([{
      path: "/a",
      construct: "ref.remote",
      severity: "operation",
      pointer: "#/paths/~1a",
    }]);
    expect(ir.omitted?.[0]?.reason).toContain("--fetch-refs");
    expect(ir.degraded).toMatchObject([{
      construct: "ref.remote",
      severity: "degraded",
      path: "/b",
      method: "get",
      pointer: "#/paths/~1b/get/responses/200/content/application~1json/schema",
    }]);
  });

  it("fetches each remote document once, follows relative refs from its URL, and parse inlines them", async () => {
    const seen: string[] = [];
    const result = await fetchRemoteRefs(parseYaml(text), { fetchImpl: fakeFetch(seen) });
    expect(result.failures).toEqual([]);
    expect(seen.sort()).toEqual(["https://specs.example.test/paths/a.yaml", "https://specs.example.test/schemas.yaml"]);

    const ir = parseOpenApi("remote-ref.yaml", text, undefined, undefined, { remoteDocs: result.docs });
    expect(ir.omitted).toBeUndefined();
    expect(ir.degraded).toBeUndefined();
    const byId = new Map(operationsOf(ir).map((op) => [op.id, op]));
    expect(byId.get("getA")?.success).toMatchObject({
      kind: "object",
      required: ["id"],
      // `#/B` inside schemas.yaml means schemas.yaml, not the entry spec.
      properties: { id: { kind: "string" }, b: { kind: "object", properties: { name: { kind: "string" } } } },
    });
    expect(byId.get("getB")?.success).toMatchObject({ kind: "object", properties: { name: { kind: "string" } } });
  });

  it("reports a URL it could not read and leaves the ref for parse to name", async () => {
    const doc = { openapi: "3.0.3", info: { title: "R", version: "1" }, paths: { "/gone": { $ref: "https://specs.example.test/gone.yaml" } } };
    const result = await fetchRemoteRefs(doc, { fetchImpl: fakeFetch([]) });
    expect(result.docs).toEqual({});
    expect(result.failures).toEqual([{ url: "https://specs.example.test/gone.yaml", reason: "HTTP 404" }]);
    const ir = parseOpenApi("gone.json", JSON.stringify(doc), undefined, undefined, { remoteDocs: result.docs });
    expect(ir.omitted).toMatchObject([{ path: "/gone", construct: "ref.remote" }]);
  });

  it("refuses plain http off loopback, credentials in the URL, and more documents than the limit", async () => {
    const seen: string[] = [];
    const schema = (ref: string) => ({ $ref: ref });
    const doc = { components: { schemas: {
      Plain: schema("http://specs.example.test/a.yaml"),
      Creds: schema("https://user:pw@specs.example.test/b.yaml"),
      One: schema("https://specs.example.test/schemas.yaml#/A"),
      Two: schema("https://specs.example.test/paths/a.yaml"),
    } } };
    const result = await fetchRemoteRefs(doc, { fetchImpl: fakeFetch(seen), maxDocuments: 1 });
    expect(seen).toEqual(["https://specs.example.test/schemas.yaml"]);
    expect(result.failures.map((row) => row.reason)).toEqual([
      "not fetched: plain http is only fetched from loopback",
      "not fetched: URL carries credentials",
      "not fetched: the limit of 1 remote documents was reached",
    ]);
  });

  it("does not fetch a prefix the overlay maps to a local folder", async () => {
    const seen: string[] = [];
    const doc = { components: { schemas: { A: { $ref: "https://specs.example.test/schemas.yaml#/A" } } } };
    const result = await fetchRemoteRefs(doc, { fetchImpl: fakeFetch(seen), refs: { "https://specs.example.test/": "./vendored/" } });
    expect(seen).toEqual([]);
    expect(result).toEqual({ docs: {}, failures: [] });
  });
});
