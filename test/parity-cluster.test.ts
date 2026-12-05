import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { nameOperation, scoreNamedPairs } from "../src/client/names/overlay.js";
import type { SemanticPair } from "../src/semantic.js";

const TOY = `
openapi: 3.0.3
info: { title: Toy Keys, version: "1" }
paths:
  /keys:
    get:
      tags: [keys]
      operationId: listKeys
      summary: List keys
      parameters:
        - in: query
          name: after
          schema: { type: string }
        - in: query
          name: org
          schema:
            anyOf:
              - { type: string }
              - { type: array, items: { type: string } }
              - {}
      responses:
        "200": { description: ok }
    post:
      tags: [keys]
      operationId: createKeys
      summary: Create a key
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
      responses:
        "200": { description: ok }
  /keys/{id}:
    get:
      tags: [keys]
      operationId: getKeys
      summary: Get a key
      parameters:
        - in: path
          name: id
          required: true
          schema: { type: string }
      responses:
        "200": { description: ok }
`;

describe("P3 cluster A surface", () => {
  const ir = parseOpenApi("toy", TOY);
  const files = generateSurfaces(ir, { sanitizeIds: true }).files;
  const ts = tsSdkSource(files) ?? "";
  const py = pySdkSource(files) ?? "";
  const mcp = files["mcp.ts"] ?? "";

  it("names parameter objects, drops operationId from docs, and documents real example calls", () => {
    expect(ts).not.toMatch(/^\s+\* operationId:/m);
    expect(py).not.toMatch(/operationId:/);
    expect(mcp).toContain("operationId");
    // The native methods (design-pr6 4.12): one named params object, a pager that walks every page.
    expect(ts).toMatch(/^  list\(params\?: KeysListParams/m);
    expect(ts).toMatch(/^  paginate\(params\?: KeysListParams/m);
    expect(ts).toMatch(/^  create\(params: KeysCreateParams/m);
    expect(ts).toMatch(/export (type|interface) KeysListParams/);
    expect(ts).toMatch(/export (type|interface) KeysCreateParams/);
    // The anyOf's unconstrained member does not swallow the declared ones. The inline
    // type is named by where it sits (operation keys.list, parameter org).
    expect(ts).toMatch(/KeysListOrg = string \| (Array<string>|KeysListOrgVariant1);/);
    expect(ts).toMatch(/KeysListOrgVariant1 = Array<string>;/);
    expect(ts).not.toMatch(/KeysListOrg = [^;]*\| unknown;/);
    // The only `key_1` is the reference store's first seeded key, used as the
    // documented path value; no identifier or body value carries a _1 suffix.
    expect(ts).not.toMatch(/name_1|key_1|keys_1/);
    // Real example calls live in the README (the native SDK's doc comment is the summary and the route).
    const readme = files["README.md"] ?? "";
    expect(readme).toContain('client.keys.get("key_1")');
    expect(readme).toContain("client.keys.paginate()");
    expect(readme).not.toContain("{ ... }");
    const getAt = ts.search(/^  get\(/m);
    const getDoc = ts.slice(ts.lastIndexOf("/**", getAt), getAt);
    expect(getDoc).toContain("Get a key");
    const again = tsSdkSource(generateSurfaces(ir, { sanitizeIds: true }).files);
    expect(again).toBe(ts);
  });

  it("keeps DET and MN on Harbor", () => {
    const harbor = parseOpenApi("harbor", readFileSync("examples/harbor/openapi.yaml", "utf8"));
    const a = tsSdkSource(generateSurfaces(harbor).files);
    const b = tsSdkSource(generateSurfaces(harbor).files);
    expect(a).toBe(b);
    expect(a).not.toMatch(/^\s+\* operationId:/m);
    const corpus = JSON.parse(readFileSync("experiments/semantic/pairs.json", "utf8")) as { pairs: SemanticPair[] };
    const scored = scoreNamedPairs(corpus.pairs);
    expect(scored.heldOut.agree).toBeGreaterThanOrEqual(120);
    const named = nameOperation(
      { method: "get", path: "/v1/customers/{id}", kind: "get", id: "x" },
      { methods: { "GET /v1/customers/{id}": "retrieve" } },
    );
    expect(named.method).toBe("retrieve");
  });
});

const ACK = `
openapi: 3.0.3
info: { title: Ack, version: "1" }
paths:
  /v1/environments/{environment_id}/work/{work_id}/ack?beta=true:
    post:
      tags: [work]
      operationId: beta_acknowledge_work
      summary: Acknowledge work
      parameters:
        - in: path
          name: environment_id
          required: true
          schema: { type: string }
        - in: path
          name: work_id
          required: true
          schema: { type: string }
      responses:
        "200": { description: ok }
`;

describe("P5 leftover names", () => {
  it("names a query-stuck path as a domain verb", () => {
    const ir = parseOpenApi("ack", ACK);
    const ts = tsSdkSource(generateSurfaces(ir, { sanitizeIds: true }).files) ?? "";
    // The route ends in the verb; the work it acts on joins it: environments.ackWork.
    expect(ts).toMatch(/^  ackWork\(/m);
    expect(ts).not.toContain("ackBetaTrue");
    const again = tsSdkSource(generateSurfaces(ir, { sanitizeIds: true }).files);
    expect(again).toBe(ts);
  });
});

