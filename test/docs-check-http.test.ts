import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { checkHttpCall } from "../src/docs-check/check-http.js";
import { applyEdits, runDocsCheck } from "../src/docs-check/index.js";
import { docsCheckExitCode, formatDocsCheck } from "../src/docs-check/report.js";
import { parseCurlCalls, parseHttpBlock, parseShell } from "../src/docs-check/shell.js";
import { buildSpecIndex, declaredOpenShapes, markDeclaredOpenObjects, routeDocPath as matchRoute } from "../src/docs-check/spec.js";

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

const WIDGETS = (servers: string) => `
openapi: 3.1.0
info: { title: Acme, version: 1.0.0 }
${servers}
paths:
  /widgets:
    get:
      operationId: listWidgets
      parameters:
        - { name: sort, in: query, required: true, schema: { type: string } }
      responses: { '200': { description: OK } }
    post:
      operationId: createWidget
      requestBody:
        required: true
        content: { application/json: { schema: { type: object, properties: { name: { type: string } } } } }
      responses: { '201': { description: Created } }
`;

const WIDGET_PAGE = [
  "```bash",
  "curl https://us.api.acme.com/v2/widgets?order=asc",
  "```",
  "",
  "```bash",
  "curl https://us.api.acme.com/v2/widgets?sort=name",
  "```",
  "",
  "```bash",
  `curl -X POST /widgets -d '{"name":"n"}'`,
  "```",
].join("\n");

async function widgets(servers: string) {
  const text = WIDGETS(servers);
  return runDocsCheck({ source: "docs", pages: [{ file: "w.md", format: "markdown", text: WIDGET_PAGE }], spec: { path: "w.yaml", ir: parseOpenApi("w.yaml", text), text } });
}

describe("spec servers that are templated or missing", () => {
  it("matches a templated server host by its variables instead of skipping every absolute curl", async () => {
    const report = await widgets("servers: [{ url: 'https://{region}.api.acme.com/v2', variables: { region: { default: us, enum: [us, eu] } } }]");
    expect(report.examples.map((example) => [example.status, example.findings.map((finding) => finding.kind)])).toEqual([
      ["drift", ["unknown-param", "missing-required"]],
      ["ok", []],
      ["ok", []],
    ]);
    expect(docsCheckExitCode(report)).toBe(1);
  });

  it("a host outside a variable's enum is still another host", async () => {
    const report = await widgets("servers: [{ url: 'https://{region}.api.acme.com/v2', variables: { region: { default: eu, enum: [eu] } } }]");
    expect(report.examples[0]!.reason).toBe("calls us.api.acme.com, not the spec server");
  });

  it("names the host and the --host flag when most requests go to a host the spec does not declare", async () => {
    const report = await widgets("");
    expect(report.examples.map((example) => example.status)).toEqual(["skipped", "skipped", "ok"]);
    expect(report.unmatchedHost).toEqual({ host: "us.api.acme.com", skipped: 2, requests: 3 });
    expect(report.notes).toContain("2 of 3 curl and HTTP examples call us.api.acme.com, which no spec server names, so they were not checked. If it is this API, rerun with --host us.api.acme.com");
    expect(formatDocsCheck(report, "text")).toContain("calls us.api.acme.com, not the spec server");
    expect([docsCheckExitCode(report), docsCheckExitCode(report, true)]).toEqual([0, 2]);
  });
});

const MAIL = `
openapi: 3.1.0
info: { title: Mail, version: 1.0.0 }
servers: [{ url: https://api.mail.test }]
paths:
  /emails:
    post: { operationId: sendEmail, responses: { '200': { description: OK } } }
  /emails/batch:
    post: { operationId: sendBatch, responses: { '200': { description: OK } } }
  /emails/{email_id}:
    parameters: [{ name: email_id, in: path, required: true, schema: { type: string } }]
    get: { operationId: getEmail, responses: { '200': { description: OK } } }
    patch: { operationId: updateEmail, responses: { '200': { description: OK } } }
  /segments/{id}:
    get:
      operationId: getSegment
      parameters: [{ name: id, in: path, required: true, schema: { type: string, format: uuid } }]
      responses: { '200': { description: OK } }
`;

describe("a path parameter that swallows a route the spec lacks", () => {
  const mail = buildSpecIndex(parseOpenApi("mail.yaml", MAIL));
  const mailCheck = (code: string) => {
    const [call] = parseCurlCalls(code);
    return checkHttpCall(mail, call!, code).issues.map((issue) => [issue.kind, issue.severity, issue.message]);
  };

  it("warns unknown-endpoint, not wrong-method, when a word fills an id beside sibling literal routes", () => {
    expect(mailCheck("curl -X POST https://api.mail.test/emails/sending")).toEqual([
      ["unknown-endpoint", "warning", "POST /emails/sending is not in the spec; sending fills {email_id} of /emails/{email_id}, but /emails has literal routes beside it, so the docs likely name a route the spec lacks"],
    ]);
    expect(mailCheck("curl https://api.mail.test/emails/4ef9a417-02e9")).toEqual([]);
  });

  it("warns when the word fails the parameter's format", () => {
    expect(mailCheck("curl https://api.mail.test/segments/metrics").map(([kind, severity]) => [kind, severity])).toEqual([["unknown-endpoint", "warning"]]);
    expect(mailCheck("curl https://api.mail.test/segments/78261eea-8f8b-4381-83c6-79fa7120f1cf")).toEqual([]);
  });

  it("reports the same for an endpoint named in prose", async () => {
    const report = await runDocsCheck({ source: "docs", pages: [{ file: "p.md", format: "markdown", text: "Legacy clients call POST /emails/sending instead." }], spec: { path: "mail.yaml", ir: parseOpenApi("mail.yaml", MAIL), text: MAIL } });
    expect(report.prose.map((finding) => [finding.kind, finding.severity])).toEqual([["unknown-endpoint", "warning"]]);
  });
});

const TYPED = `
openapi: 3.1.0
info: { title: Typed, version: 1.0.0 }
servers: [{ url: https://api.typed.test }]
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { name: limit, in: query, schema: { type: integer } }
        - { name: ratio, in: query, schema: { type: number } }
        - { name: archived, in: query, schema: { type: boolean } }
        - { name: Typed-Version, in: header, required: true, schema: { type: string } }
      responses: { '200': { description: OK } }
`;

describe("query value types and required headers", () => {
  const typed = buildSpecIndex(parseOpenApi("typed.yaml", TYPED));
  const typedCheck = (code: string) => {
    const [call] = parseCurlCalls(code);
    return checkHttpCall(typed, call!, code).issues.map((issue) => [issue.kind, issue.severity, issue.found]);
  };

  it("invalid-type for a query value that is not the declared integer, number or boolean", () => {
    expect(typedCheck(`curl "https://api.typed.test/items?limit=abc&ratio=x1&archived=maybe" -H "Typed-Version: 2"`)).toEqual([
      ["invalid-type", "error", "limit=abc"],
      ["invalid-type", "error", "ratio=x1"],
      ["invalid-type", "error", "archived=maybe"],
    ]);
    expect(typedCheck(`curl "https://api.typed.test/items?limit=10&ratio=0.5&archived=true" -H "Typed-Version: 2"`)).toEqual([]);
    expect(typedCheck(`curl "https://api.typed.test/items?limit={LIMIT}" -H "Typed-Version: 2"`)).toEqual([]);
  });

  it("missing-required for a required header parameter the curl leaves out", () => {
    expect(typedCheck(`curl https://api.typed.test/items`)).toEqual([["missing-required", "warning", undefined]]);
  });
});
