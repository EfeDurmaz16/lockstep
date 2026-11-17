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

  it("points at the file and line of each changed operation", () => {
    const scan = scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report });
    const create = scan.findings.find((finding) => finding.operationId === "createShipment");
    const source = readFileSync(join(HARBOR_CLIENTS, "typescript/sdk.ts"), "utf8").split("\n");
    expect(create).toMatchObject({ kind: "changed", breaking: true });
    expect(create?.changes.map((change) => change.id)).toEqual(["C06"]);
    expect(source[(create?.refs[0]?.line ?? 0) - 1]).toContain("\"/v1/shipments\"");
    expect(create?.refs[0]?.symbol).toBe("createShipment");
    expect(scan.suggestedBump).toBe("major");
  });

  it("catches the Python client's misspelled route as a missing operation", () => {
    // examples/harbor/clients/python/sdk.py posts to /v1/shipment. That is the known published-client bug.
    const scan = scanHandwritten({ target: python, after: v2.ir, before: v1.ir, report });
    expect(scan.findings.filter((finding) => finding.kind === "missing").map((finding) => finding.operationId).sort()).toEqual(["createShipment", "listShipments"]);
  });

  it("reports a call to an operation the spec removed", () => {
    // Reverse the change: v2 is the old spec, v1 the new one, so listShipments is removed.
    const reverse = diffIr(v2.ir, v1.ir);
    const files = [{ file: "client.ts", text: "async listShipments() {\n  return this.request(\"GET\", \"/v1/shipments\");\n}\n" }];
    const scan = scanHandwritten({ target: node, after: v1.ir, before: v2.ir, report: reverse, files });
    expect(scan.findings.find((finding) => finding.kind === "removed")).toMatchObject({ operationId: "listShipments", breaking: true, refs: [{ file: "client.ts", line: 2 }] });
  });

  it("renders the same issue body for the same findings, with links to file and line", () => {
    const scan = scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report });
    const links = { blobBase: "https://github.com/acme/harbor-node/blob/HEAD" };
    const body = renderIssueBody(scan, v2.ir, links);
    expect(body).toBe(renderIssueBody(scanHandwritten({ target: node, after: v2.ir, before: v1.ir, report }), v2.ir, links));
    expect(body.startsWith(issueMarker(node))).toBe(true);
    expect(body).toMatch(/\[`sdk\.ts:\d+` \(`createShipment`\)\]\(https:\/\/github\.com\/acme\/harbor-node\/blob\/HEAD\/sdk\.ts#L\d+\)/);
    expect(body).toContain("`country` is now required in `NewShipment`");
    expect(body).toContain("### Operations in the spec with no call in this SDK");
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
