import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { operationsOf } from "../src/ir.js";
import { parseOpenApi } from "./helpers/compat.js";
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

/** Every test host is public unless a test says otherwise. */
const publicLookup = async (): Promise<string[]> => ["93.184.215.14"];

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
    const result = await fetchRemoteRefs(parseYaml(text), { fetchImpl: fakeFetch(seen), lookupImpl: publicLookup });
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
    const result = await fetchRemoteRefs(doc, { fetchImpl: fakeFetch([]), lookupImpl: publicLookup });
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
    const result = await fetchRemoteRefs(doc, { fetchImpl: fakeFetch(seen), lookupImpl: publicLookup, maxDocuments: 1 });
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
    const result = await fetchRemoteRefs(doc, { fetchImpl: fakeFetch(seen), lookupImpl: publicLookup, refs: { "https://specs.example.test/": "./vendored/" } });
    expect(seen).toEqual([]);
    expect(result).toEqual({ docs: {}, redirects: {}, failures: [] });
  });

  it("checks the URL policy on every redirect hop, not only on the URL the spec wrote", async () => {
    // Server B serves a document on all interfaces; server A, on loopback, redirects to it over plain http on 0.0.0.0.
    const listen = (server: Server, host: string) =>
      new Promise<number>((done) => server.listen(0, host, () => done((server.address() as AddressInfo).port)));
    const b = createServer((_req, res) => res.end("Secret: { type: object, properties: { internal: { type: string } } }\n"));
    const portB = await listen(b, "0.0.0.0");
    const a = createServer((_req, res) => {
      res.writeHead(302, { location: `http://0.0.0.0:${portB}/meta` });
      res.end();
    });
    const portA = await listen(a, "127.0.0.1");
    try {
      const doc = { components: { schemas: { S: { $ref: `http://127.0.0.1:${portA}/x.yaml#/Secret` } } } };
      const result = await fetchRemoteRefs(doc);
      expect(result.docs).toEqual({});
      expect(result.failures).toEqual([{
        url: `http://127.0.0.1:${portA}/x.yaml`,
        reason: `not fetched: redirected to http://0.0.0.0:${portB}/meta: plain http is only fetched from loopback`,
      }]);
    } finally {
      a.close();
      b.close();
    }
  });

  it("refuses a public host that redirects to loopback or to a host on a private address", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      seen.push(url);
      if (url === "https://specs.example.test/a.yaml") return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/admin" } });
      if (url === "https://specs.example.test/b.yaml") return new Response(null, { status: 301, headers: { location: "https://metadata.internal.test/latest" } });
      return new Response("A: {type: string}", { status: 200 });
    }) as typeof fetch;
    const lookupImpl = async (host: string): Promise<string[]> => (host === "metadata.internal.test" ? ["169.254.169.254"] : ["93.184.215.14"]);
    const doc = { components: { schemas: {
      A: { $ref: "https://specs.example.test/a.yaml" },
      B: { $ref: "https://specs.example.test/b.yaml" },
      C: { $ref: "https://intranet.example.test/c.yaml" },
    } } };
    const result = await fetchRemoteRefs(doc, {
      fetchImpl,
      lookupImpl: async (host) => (host === "intranet.example.test" ? ["10.0.0.7"] : lookupImpl(host)),
    });
    expect(seen).toEqual(["https://specs.example.test/a.yaml", "https://specs.example.test/b.yaml"]);
    expect(result.docs).toEqual({});
    expect(result.failures.map((row) => row.reason)).toEqual([
      "not fetched: redirected to http://127.0.0.1:8080/admin: redirect to a loopback host",
      "not fetched: redirected to https://metadata.internal.test/latest: host metadata.internal.test resolves to a metadata address (169.254.169.254), not a public host; pass allowPrivateHosts to read it",
      "not fetched: host intranet.example.test resolves to a private address (10.0.0.7), not a public host; pass allowPrivateHosts to read it",
    ]);
  });

  it("stops reading a body at maxBytes instead of buffering all of it", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 1000) controller.close();
        else controller.enqueue(new Uint8Array(1024).fill(0x20));
      },
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
    const doc = { components: { schemas: { Big: { $ref: "https://specs.example.test/big.yaml" } } } };
    const result = await fetchRemoteRefs(doc, { fetchImpl, lookupImpl: publicLookup, maxBytes: 4096 });
    expect(result.failures).toEqual([{ url: "https://specs.example.test/big.yaml", reason: "larger than 4096 bytes" }]);
    expect(pulled).toBeLessThan(20);
  });

  it("refuses on a declared content-length before reading the body", async () => {
    const fetchImpl = (async () => new Response("x".repeat(10), { status: 200, headers: { "content-length": "999999999" } })) as unknown as typeof fetch;
    const doc = { components: { schemas: { Big: { $ref: "https://specs.example.test/big.yaml" } } } };
    const result = await fetchRemoteRefs(doc, { fetchImpl, lookupImpl: publicLookup, maxBytes: 4096 });
    expect(result.failures).toEqual([{ url: "https://specs.example.test/big.yaml", reason: "larger than 4096 bytes" }]);
  });

  it("resolves relative refs in a redirected document against the URL it was served from", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      seen.push(url);
      if (url === "https://specs.example.test/latest/a.yaml") {
        return new Response(null, { status: 302, headers: { location: "https://cdn.example.test/v2/a.yaml" } });
      }
      if (url === "https://cdn.example.test/v2/a.yaml") return new Response("A: { $ref: './b.yaml#/B' }", { status: 200 });
      if (url === "https://cdn.example.test/v2/b.yaml") return new Response("B: { type: object, required: [v2], properties: { v2: { type: string } } }", { status: 200 });
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    const spec = {
      openapi: "3.0.3",
      info: { title: "R", version: "1" },
      paths: { "/a": { get: { operationId: "getA", responses: { 200: { description: "ok", content: { "application/json": { schema: { $ref: "https://specs.example.test/latest/a.yaml#/A" } } } } } } } },
    };
    const result = await fetchRemoteRefs(spec, { fetchImpl, lookupImpl: publicLookup });
    expect(result.failures).toEqual([]);
    expect(seen).toEqual(["https://specs.example.test/latest/a.yaml", "https://cdn.example.test/v2/a.yaml", "https://cdn.example.test/v2/b.yaml"]);
    expect(result.redirects).toEqual({ "https://specs.example.test/latest/a.yaml": "https://cdn.example.test/v2/a.yaml" });
    const ir = parseOpenApi("redirected.json", JSON.stringify(spec), undefined, undefined, {
      remoteDocs: result.docs,
      remoteRedirects: result.redirects,
    });
    expect(ir.degraded).toBeUndefined();
    expect(operationsOf(ir)[0]?.success).toMatchObject({ kind: "object", required: ["v2"] });
  });
  // security/SEC-05: the forms a naive host check misses. The address classes are the runtime's, so an
  // IPv4-mapped IPv6 address is judged by the IPv4 address it carries, and the reason says it is refused.
  it("refuses IPv4-mapped loopback and metadata addresses and 0.0.0.0, with a refusal in the reason, sending nothing", async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      res.end("X: { type: string }\n");
    });
    const port = await new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));
    try {
      const doc = { components: { schemas: {
        Mapped: { $ref: `http://[::ffff:127.0.0.1]:${port}/m.yaml#/X` },
        Zero: { $ref: `http://0.0.0.0:${port}/z.yaml#/X` },
        Meta: { $ref: "https://[::ffff:169.254.169.254]/latest.yaml#/X" },
        Hex: { $ref: "https://[::ffff:a9fe:a9fe]/hex.yaml#/X" },
      } } };
      const result = await fetchRemoteRefs(doc);
      expect(hits).toBe(0);
      expect(result.docs).toEqual({});
      expect(result.failures.map((row) => row.reason)).toEqual([
        "not fetched: plain http is only fetched from loopback",
        "not fetched: plain http is only fetched from loopback",
        "not fetched: host ::ffff:a9fe:a9fe resolves to a metadata address (::ffff:a9fe:a9fe), not a public host; pass allowPrivateHosts to read it",
        "not fetched: host ::ffff:a9fe:a9fe resolves to a metadata address (::ffff:a9fe:a9fe), not a public host; pass allowPrivateHosts to read it",
      ]);
    } finally {
      server.close();
    }
  });
});
