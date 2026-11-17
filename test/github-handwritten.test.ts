import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diffIr } from "../src/impact.js";
import { parseFleet, globMatch } from "../src/github/fleet.js";
import { renderIssueBody, scanHandwritten, issueMarker } from "../src/github/handwritten.js";
import { enclosingSymbol, findOperationRefs, methodsNear, pathPattern } from "../src/github/scan.js";
import { harbor, HARBOR_CLIENTS } from "./helpers/github-fixture.js";

const needle = (method: string, path: string) => ({ operationId: "op", method, path, names: [] });

describe("finding an operation in source text", () => {
  it("matches a route in every placeholder style, and not a longer or shorter route", () => {
    const route = pathPattern("/v1/orders/{id}/items");
    for (const line of [
      "return this.request(\"GET\", `/v1/orders/${encodeURIComponent(String(id))}/items`);",
      "return self._request(\"GET\", f\"/v1/orders/{str(id)}/items\")",
      "url := fmt.Sprintf(\"/v1/orders/%s/items\", id)",
      "get '/v1/orders/:id/items'",
      "fetch(base + \"/v1/orders/\" + id + \"/items\")",
      "curl https://api.harbor.test/v1/orders/<id>/items",
    ]) expect(route.test(line), line).toBe(true);
    for (const line of [
      "\"/v1/orders/{id}/items/{item}\"",
      "`/v1/orders/${id}`",
      "\"/v1/orders/{id}/item\"",
      "\"/v1/orders/{id}/items_archive\"",
    ]) expect(route.test(line), line).toBe(false);
  });

  it("credits a trailing concatenation to the by-id route, not to the list route", () => {
    const byId = { operationId: "getCustomer", method: "get", path: "/v1/customers/{id}", names: [] };
    const list = { operationId: "listCustomers", method: "get", path: "/v1/customers", names: [] };
    for (const line of [
      "return this.request('GET', '/v1/customers/' + id);",
      "return self._get(\"/v1/customers/\" + cid)",
      "req, _ := http.NewRequest(http.MethodGet, base+\"/v1/customers/\" + id, nil)",
      "return this.request(\"GET\", \"/v1/customers/\" + encodeURIComponent(String(id)));",
    ]) {
      expect(findOperationRefs("f", line, byId), line).toHaveLength(1);
      expect(findOperationRefs("f", line, list), line).toEqual([]);
    }
    // A nested route built by concatenation belongs to neither.
    const nested = "return this.request('GET', '/v1/customers/' + id + '/orders');";
    expect(findOperationRefs("f", nested, byId)).toEqual([]);
    expect(findOperationRefs("f", nested, list)).toEqual([]);
    // The list route with a trailing slash is still the list route.
    expect(findOperationRefs("f", "return self._get(\"/v1/customers/\")", list)).toHaveLength(1);
  });

  it("anchors a route where the literal or the base URL ends, so a nested route is not a top-level one", () => {
    // From resend 2.51.0 (resend/inboxes/threads/emails/_inbox_thread_emails.py:331): this is not GET /emails.
    const emails = { operationId: "listEmails", method: "get", path: "/emails", names: [] };
    for (const line of [
      "f\"{inbox_path(inbox_id)}/threads/{thread_id}/emails\",",
      "return this.request(\"GET\", \"/domains/\" + id + \"/emails\");",
      "`/v1/threads/${id}/emails`",
    ]) expect(findOperationRefs("f", line, emails), line).toEqual([]);
    for (const line of [
      "path = \"/emails\"",
      "return f\"{base_url}/emails\"",
      "fetch(`${this.baseUrl}/emails`)",
      "fetch(base + \"/emails\")",
      "curl https://api.resend.com/emails",
      "- `GET /emails` lists sent emails",
      "curl \"$BASE_URL/emails\"",
    ]) expect(findOperationRefs("f", line, emails), line).toHaveLength(1);
  });

  it("does not count a Python docstring as an implementation", () => {
    const keys = { operationId: "listApiKeys", method: "get", path: "/api-keys", names: [] };
    // From resend 2.51.0 (resend/pagination_helper.py:14).
    const text = ["def build(base_path):", "    \"\"\"", "    path: The base API path (e.g., \"/api-keys\")", "    \"\"\"", "    return base_path", "base_path = \"/api-keys\""].join("\n");
    expect(findOperationRefs("p.py", text, keys, new Set(), { comments: "python" }).map((ref) => ref.line)).toEqual([6]);
    expect(findOperationRefs("p.py", "    \"\"\"Calls GET \"/api-keys\".\"\"\"", keys, new Set(), { comments: "python" })).toEqual([]);
  });

  it("does not count commented-out code as an implementation", () => {
    const remove = { operationId: "deleteCustomer", method: "delete", path: "/v1/customers/{id}", names: [] };
    for (const [style, line] of [
      ["c", "// TODO: this.request('DELETE', `/v1/customers/${id}`)"],
      ["c", " * this.request('DELETE', `/v1/customers/${id}`)"],
      ["c", "\t// req, _ := http.NewRequest(http.MethodDelete, \"/v1/customers/\" + id, nil)"],
      ["python", "    # return self._request(\"DELETE\", f\"/v1/customers/{id}\")"],
    ] as const) {
      expect(findOperationRefs("f", line, remove, new Set(), { comments: style }), line).toEqual([]);
    }
    expect(findOperationRefs("sdk.ts", "this.request('DELETE', `/v1/customers/${id}`)", remove, new Set(), { comments: "c" })).toHaveLength(1);
    // Inside a block comment with no leading stars.
    expect(findOperationRefs("sdk.ts", "/*\nthis.request('DELETE', `/v1/customers/${id}`)\n*/", remove, new Set(), { comments: "c" })).toEqual([]);
    // An Accept header is a string, not the start of a block comment.
    expect(findOperationRefs("sdk.ts", "const headers = { accept: \"*/*\" };\nthis.request('DELETE', `/v1/customers/${id}`)", remove, new Set(), { comments: "c" })).toHaveLength(1);
    // A TypeScript private field starts with #, and it is code.
    expect(findOperationRefs("sdk.ts", "  #remove = (id) => this.request('DELETE', `/v1/customers/${id}`);", remove, new Set(), { comments: "c" })).toHaveLength(1);
  });

  it("tells POST from GET on the same route by the method written next to it", () => {
    const text = [
      "async createShipment(body) {",
      "  return this.request(\"POST\", \"/v1/shipments\", body);",
      "}",
    ].join("\n");
    const siblings = new Set(["post"]);
    expect(findOperationRefs("sdk.ts", text, needle("post", "/v1/shipments"), new Set(["get"]))).toMatchObject([{ line: 2, symbol: "createShipment", via: "path" }]);
    expect(findOperationRefs("sdk.ts", text, needle("get", "/v1/shipments"), siblings)).toEqual([]);
  });

  it("reads a route with no method nearby as GET", () => {
    const text = "const rows = await fetch(`${base}/v1/shipments`);";
    expect(findOperationRefs("a.ts", text, needle("get", "/v1/shipments"), new Set(["post"]))).toHaveLength(1);
    expect(findOperationRefs("a.ts", text, needle("post", "/v1/shipments"), new Set(["get"]))).toEqual([]);
  });

  it("recognizes method spellings across languages", () => {
    expect([...methodsNear(["requests.post(url, json=body)"])]).toEqual(["post"]);
    expect([...methodsNear(["req, _ := http.NewRequest(http.MethodDelete, url, nil)"])]).toEqual(["delete"]);
    expect([...methodsNear(["- `orders create` - `POST /v1/orders`"])]).toEqual(["post"]);
    expect([...methodsNear(["curl -X PATCH https://x/v1/a"])]).toEqual(["patch"]);
  });

  it("names the enclosing function, not a call on the way up", () => {
    const lines = ["class Client:", "    def getOrder(self, id):", "        if id:", "            data = self._request(\"GET\", f\"/v1/orders/{id}\")"];
    expect(enclosingSymbol(lines, 3)).toBe("getOrder");
  });
});

describe("hand-written Harbor SDKs against v2", () => {
  const v1 = harbor(1);
  const v2 = harbor(2);
  const report = diffIr(v1.ir, v2.ir);
  const fleet = parseFleet(`sdks:
  - { id: python, repo: acme/harbor-python, kind: handwritten, language: python, checkout: ${join(HARBOR_CLIENTS, "python")} }
  - { id: node, repo: acme/harbor-node, kind: handwritten, language: ts, checkout: ${join(HARBOR_CLIENTS, "typescript")} }
`, "/tmp/fleet.yml");
  const [python, node] = fleet.targets;
  if (python?.kind !== "handwritten" || node?.kind !== "handwritten") throw new Error("fixture");

  it("reports the new operation as missing in the TypeScript client, next to its closest code", () => {
    const scan = scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report });
    const missing = scan.findings.filter((finding) => finding.kind === "missing");
    expect(missing.map((finding) => `${finding.method} ${finding.path}`)).toEqual(["GET /v1/shipments"]);
    expect(missing[0]?.refsAreNeighbours).toBe(true);
    expect(missing[0]?.refs[0]?.file).toBe("sdk.ts");
    expect(scan.operationsFound).toBe(12);
  });

  /** The Harbor TypeScript client plus typed models, as a typed hand-written SDK would have. */
  const MODELS = [
    "export interface Customer {",
    "  id: string;",
    "  email: string;",
    "}",
    "export interface NewShipment {",
    "  order_id: string;",
    "}",
    "export type OrderStatus = \"pending\" | \"paid\" | \"cancelled\";",
  ].join("\n");
  const typed = (models = MODELS) => [{ file: "sdk.ts", text: readFileSync(join(HARBOR_CLIENTS, "typescript/sdk.ts"), "utf8") }, { file: "models.ts", text: models }];

  it("points at the file and line of each change a typed SDK must follow", () => {
    const scan = scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report, files: typed() });
    const create = scan.findings.find((finding) => finding.operationId === "createShipment");
    const source = readFileSync(join(HARBOR_CLIENTS, "typescript/sdk.ts"), "utf8").split("\n");
    expect(create).toMatchObject({ kind: "changed", breaking: true });
    expect(create?.changes.map((change) => change.id)).toEqual(["C06"]);
    expect(source[(create?.refs[0]?.line ?? 0) - 1]).toContain("\"/v1/shipments\"");
    expect(create?.refs[0]?.symbol).toBe("createShipment");
    // The type that lacks the newly required field.
    expect(create?.detailRefs[0]).toMatchObject({ file: "models.ts", line: 5 });
    // The removed enum value, where the SDK still spells it.
    expect(scan.findings.find((finding) => finding.changes.some((change) => change.id === "C03"))?.detailRefs[0]).toMatchObject({ file: "models.ts", line: 8 });
    expect(scan.suggestedBump).toBe("major");
  });

  it("does not list a change the SDK passes through untyped, nor one its code already handles", () => {
    // The Harbor TypeScript client sends `body` as given and returns JSON as is: a new required field is the caller's.
    const untyped = scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report });
    expect(untyped.findings.filter((finding) => finding.kind === "changed")).toEqual([]);
    const handled = scanHandwritten({
      target: node, after: v2.ir, before: v1.ir, report,
      files: typed("export interface Customer {\n  id: string;\n  email: string | null;\n  note?: string;\n}\nexport interface NewShipment {\n  order_id: string;\n  country: string;\n}\nexport type OrderStatus = \"pending\" | \"paid\";\n"),
    });
    expect(handled.findings.filter((finding) => finding.kind === "changed")).toEqual([]);
  });

  it("catches the Python client's misspelled route as a missing operation", () => {
    // examples/harbor/clients/python/sdk.py posts to /v1/shipment. That is the known published-client bug.
    const scan = scanHandwritten({ target: python, after: v2.ir, before: v1.ir, report });
    expect(scan.findings.filter((finding) => finding.kind === "missing").map((finding) => finding.operationId).sort()).toEqual(["createShipment", "listShipments"]);
  });

  it("skips commented-out calls in the SDK's own language", () => {
    const files = [{ file: "sdk.ts", text: "// this.request(\"POST\", \"/v1/orders\", body)\nthis.request(\"GET\", \"/v1/orders\");\n" }];
    const scan = scanHandwritten({ target: node, after: v1.ir, files });
    expect(scan.findings.find((finding) => finding.operationId === "createOrder")?.kind).toBe("missing");
    expect(scan.findings.some((finding) => finding.operationId === "listOrders")).toBe(false);
  });

  it("reports a call to an operation the spec removed", () => {
    // Reverse the change: v2 is the old spec, v1 the new one, so listShipments is removed.
    const reverse = diffIr(v2.ir, v1.ir);
    const files = [{ file: "client.ts", text: "async listShipments() {\n  return this.request(\"GET\", \"/v1/shipments\");\n}\n" }];
    const scan = scanHandwritten({ target: node, after: v1.ir, before: v2.ir, report: reverse, files });
    expect(scan.findings.find((finding) => finding.kind === "removed")).toMatchObject({ operationId: "listShipments", breaking: true, refs: [{ file: "client.ts", line: 2 }] });
  });

  it("renders the same issue body for the same findings, with links to file and line", () => {
    const scan = scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report, files: typed() });
    const links = { blobBase: "https://github.com/acme/harbor-node/blob/HEAD" };
    const body = renderIssueBody(scan, v2.ir, links);
    expect(body).toBe(renderIssueBody(scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report, files: typed() }), v2.ir, links));
    expect(body.startsWith(issueMarker(node))).toBe(true);
    expect(body).toMatch(/\[`sdk\.ts:\d+` \(`createShipment`\)\]\(https:\/\/github\.com\/acme\/harbor-node\/blob\/HEAD\/sdk\.ts#L\d+\)/);
    expect(body).toMatch(/- \[ \] \*\*Breaking\.\*\* `country` is now required in `NewShipment`.* \(C06\) <!-- lockstep:item [0-9a-f]{12} -->/);
    expect(body).toContain("### Operations in the spec with no call in this SDK");
    expect(body).toMatch(/<!-- lockstep:state [A-Za-z0-9_-]+ -->\n$/);
  });

  it("says so when there was no checkout to read, instead of calling everything missing", () => {
    const scan = scanHandwritten({ target: { ...node, checkout: undefined }, after: v2.ir, before: v1.ir, report });
    expect(scan.scanned).toBe(false);
    expect(scan.findings.some((finding) => finding.kind === "missing")).toBe(false);
    expect(renderIssueBody(scan, v2.ir)).toContain("No checkout of this SDK was available");
  });
});

describe("fleet file", () => {
  it("rejects a typo instead of ignoring it", () => {
    expect(() => parseFleet("sdks:\n  - { id: a, repo: acme/x, pth: sdk }\n", "f.yml")).toThrow(/unknown key "pth"/);
    expect(() => parseFleet("sdks:\n  - { id: a, repo: acme }\n", "f.yml")).toThrow(/owner\/name/);
    expect(() => parseFleet("sdks:\n  - { id: a, repo: acme/x }\n  - { id: a, repo: acme/y }\n", "f.yml")).toThrow(/used twice/);
    expect(() => parseFleet("sdks:\n  - { id: a, repo: acme/x, path: ../other }\n", "f.yml")).toThrow(/inside the repository/);
    expect(() => parseFleet("sdks:\n  - { id: a, repo: acme/x, branch: main, base: main }\n", "f.yml")).toThrow(/same branch/);
    expect(() => parseFleet("sdks:\n  - { id: a, repo: acme/x, kind: handwritten }\n", "f.yml")).toThrow(/language/);
  });

  it("gives each generated SDK its own branch and normalizes the kit folder", () => {
    const fleet = parseFleet("sdks:\n  - { id: node, repo: acme/x, path: ./packages/sdk/ }\n", "f.yml");
    expect(fleet.targets[0]).toMatchObject({ kind: "generated", branch: "lockstep/sync-node", path: "packages/sdk", allowWorkflows: false });
  });

  it("matches include globs the way a reader expects", () => {
    expect(globMatch("src/**", "src/harbor/__init__.py")).toBe(true);
    expect(globMatch("*.py", "sdk.py")).toBe(true);
    expect(globMatch("*.py", "src/a.py")).toBe(false);
    expect(globMatch("sdk.ts", "sdk.tsx")).toBe(false);
  });
});
