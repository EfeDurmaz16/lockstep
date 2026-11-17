import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { checkHttpCall } from "../src/docs-check/check-http.js";
import { applyEdits, runDocsCheck } from "../src/docs-check/index.js";
import { parseCurlCalls, parseHttpBlock, parseShell } from "../src/docs-check/shell.js";
import { buildSpecIndex, declaredOpenShapes, markDeclaredOpenObjects, matchRoute } from "../src/docs-check/spec.js";

const SPEC = `
openapi: 3.1.0
info: { title: Shop, version: 1.0.0 }
servers: [{ url: https://api.shop.test/v2 }]
components:
  schemas:
    Order:
      type: object
      required: [id, status]
      properties:
        id: { type: string }
        status: { type: string, enum: [open, paid, shipped] }
        total: { type: integer }
        lines:
          type: array
          items:
            type: object
            required: [sku]
            properties:
              sku: { type: string }
              qty: { type: integer }
    Metrics:
      type: object
      properties:
        period: { type: string }
      additionalProperties: { type: number }
paths:
  /orders:
    get:
      operationId: listOrders
      parameters:
        - { name: status, in: query, schema: { type: string, enum: [open, paid, shipped] } }
        - { name: store_id, in: query, required: true, schema: { type: string } }
      responses: { '200': { description: OK, content: { application/json: { schema: { type: array, items: { $ref: '#/components/schemas/Order' } } } } } }
    post:
      operationId: createOrder
      requestBody:
        required: true
        content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } }
      responses: { '201': { description: Created, content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } } }
  /orders/{order_id}:
    get:
      operationId: getOrder
      parameters: [{ name: order_id, in: path, required: true, schema: { type: string } }]
      responses: { '200': { description: OK, content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } } }
  /metrics:
    get:
      operationId: getMetrics
      responses: { '200': { description: OK, content: { application/json: { schema: { $ref: '#/components/schemas/Metrics' } } } } }
`;

const ir = parseOpenApi("shop.yaml", SPEC);
const index = buildSpecIndex(ir);

function check(code: string) {
  const [call] = parseCurlCalls(code);
  if (!call) throw new Error("no curl call");
  return checkHttpCall(index, call, code);
}

describe("shell reading for curl examples", () => {
  it("keeps ANSI-C $'...' bodies, line continuations and the URL span", () => {
    const code = "curl -X POST 'https://api.shop.test/v2/orders' \\\n  -H 'Content-Type: application/json' \\\n  -d $'{\\n  \"id\": \"o_1\",\n  \"status\": \"open\"\n}'";
    const [call] = parseCurlCalls(code);
    expect(call!.method).toBe("POST");
    expect(call!.body).toMatchObject({ kind: "json", value: { id: "o_1", status: "open" } });
    expect(code.slice(call!.spans.url!.start, call!.spans.url!.end)).toBe("'https://api.shop.test/v2/orders'");
  });

  it("reads -XPOST, --json, -G with -d as query, and a $ prompt", () => {
    expect(parseCurlCalls("$ curl -XPOST https://api.shop.test/v2/orders --json '{\"id\":\"1\",\"status\":\"open\"}'")[0]).toMatchObject({ method: "POST", methodExplicit: true, body: { kind: "json" } });
    expect(parseCurlCalls("curl -G https://api.shop.test/v2/orders -d status=paid -d store_id=s1")[0]).toMatchObject({ method: "GET", query: [["status", "paid"], ["store_id", "s1"]] });
    expect(parseShell("# comment\ncurl a | jq .id").map((command) => command.words[0]!.value)).toEqual(["curl", "jq"]);
  });

  it("reads a raw HTTP block with a Host header", () => {
    const [call] = parseHttpBlock("GET /v2/orders/o_1 HTTP/1.1\nHost: api.shop.test\nAccept: application/json\n");
    expect(call).toMatchObject({ method: "GET", host: "api.shop.test", path: "/v2/orders/o_1" });
  });
});

describe("route matching", () => {
  it("strips the server base path and prefers literal segments", () => {
    expect(matchRoute(index, "GET", "/v2/orders/o_1")).toMatchObject({ kind: "match", pathValues: { order_id: "o_1" } });
    expect(matchRoute(index, "GET", "/orders/{id}")).toMatchObject({ kind: "match" });
  });

  it("does not let a docs placeholder stand in for a literal segment", () => {
    expect(matchRoute(index, "GET", "/v2/{resource}")).toMatchObject({ kind: "none" });
  });
});

describe("each failure kind against the spec", () => {
  it("unknown-endpoint names the closest route and fixes the path", () => {
    const code = "curl https://api.shop.test/v2/order/o_1";
    const result = check(code);
    expect(result.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-endpoint", "GET /orders/{order_id}"]]);
    expect(applyEdits(code, result.issues[0]!.edits!)).toBe("curl https://api.shop.test/v2/orders/o_1");
  });

  it("wrong-method rewrites -X", () => {
    const code = "curl -X DELETE https://api.shop.test/v2/orders?store_id=s1";
    const result = check(code);
    expect(result.issues.map((issue) => issue.kind)).toEqual(["wrong-method"]);
    expect(applyEdits(code, result.issues[0]!.edits!)).toBe("curl -X GET https://api.shop.test/v2/orders?store_id=s1");
  });

  it("unknown-param suggests the declared name", () => {
    const result = check("curl 'https://api.shop.test/v2/orders?state=paid&store_id=s1'");
    expect(result.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["unknown-param", "status"]]);
  });

  it("missing-required covers query params and body fields", () => {
    expect(check("curl https://api.shop.test/v2/orders").issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-required", "store_id"]]);
    const code = `curl -X POST https://api.shop.test/v2/orders -d '{"id": "o_1"}'`;
    const result = check(code);
    expect(result.issues.map((issue) => [issue.kind, issue.expected])).toEqual([["missing-required", "status"]]);
    expect(applyEdits(code, result.issues[0]!.edits!)).toBe(`curl -X POST https://api.shop.test/v2/orders -d '{"status": "open", "id": "o_1"}'`);
  });

  it("unknown-field and invalid-enum reach into arrays of objects", () => {
    const result = check(`curl -X POST https://api.shop.test/v2/orders -d '{"id": "o_1", "status": "closed", "lines": [{"sku": "a", "quantity": 2}]}'`);
    expect(result.issues.map((issue) => [issue.kind, issue.found])).toEqual([["invalid-enum", "closed"], ["unknown-field", "lines.0.quantity"]]);
  });

  it("invalid-type catches a string where the spec wants an integer", () => {
    const result = check(`curl -X POST https://api.shop.test/v2/orders -d '{"id": "o_1", "status": "open", "total": "12"}'`);
    expect(result.issues.map((issue) => [issue.kind, issue.found, issue.expected])).toEqual([["invalid-type", "string", "integer"]]);
  });

  it("unknown-response-field reads jq paths piped from curl", () => {
    const result = check("curl https://api.shop.test/v2/orders/o_1 | jq '.state'");
    expect(result.issues.map((issue) => [issue.kind, issue.found])).toEqual([["unknown-response-field", "state"]]);
  });

  it("skips calls to another host instead of reporting them", () => {
    expect(check("curl https://oauth.other.test/token").skipped).toBe("calls oauth.other.test, not the spec server");
  });

  it("treats a schema with declared additionalProperties as a map, not a closed object", () => {
    const local = parseOpenApi("shop.yaml", SPEC);
    markDeclaredOpenObjects(local.schemas, SPEC);
    const code = "curl https://api.shop.test/v2/metrics | jq '.sent'";
    const [call] = parseCurlCalls(code);
    expect(checkHttpCall(buildSpecIndex(local), call!, code).issues).toEqual([]);
    expect([...declaredOpenShapes(SPEC)]).toEqual(["period"]);
  });
});

const EVENTS_SPEC = `
openapi: 3.1.0
info: { title: Acme, version: 1.0.0 }
servers: [{ url: https://api.acme.com }]
paths:
  /events:
    post:
      operationId: track
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              additionalProperties: true
              required: [name]
              properties:
                name: { type: string }
                props:
                  type: object
                  additionalProperties: true
                  properties:
                    source: { type: string }
                context:
                  type: object
                  properties:
                    ip: { type: string }
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                additionalProperties: true
                properties:
                  id: { type: string }
`;

const EVENTS_PAGE = [
  "# Track an event",
  "",
  "```bash",
  `curl -X POST https://api.acme.com/events -d '{"name":"signup","plan":"pro","props":{"source":"web","campaign":"x"},"context":{"ipp":"1.2.3.4"}}'`,
  "```",
  "",
  "```json Response",
  `{"id":"1","received_at":"now"}`,
  "```",
  "",
].join("\n");

describe("objects that declare additionalProperties inline or nested", () => {
  it("accepts extra keys on inline and nested open objects and still flags a closed nested one", async () => {
    const report = await runDocsCheck({
      source: "events.md",
      pages: [{ file: "events.md", text: EVENTS_PAGE, format: "markdown" }],
      spec: { path: "events.yaml", ir: parseOpenApi("events.yaml", EVENTS_SPEC), text: EVENTS_SPEC },
    });
    const findings = report.examples.flatMap((example) => example.findings.map((finding) => [finding.kind, finding.found]));
    expect(findings).toEqual([["unknown-field", "context.ipp"]]);
  });
});
