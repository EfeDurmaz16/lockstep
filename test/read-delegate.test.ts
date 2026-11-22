import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { companyDependencies, resolveDelegation, packageKey } from "../src/read/delegate.js";
import { readSnippetModel } from "./helpers/read.js";
import { dependenciesOf, listSourceFiles } from "../src/read/files.js";
import { requestId, type MethodNode, type Provenance, type RequestFact, type SdkModel } from "../src/read/model.js";
import { detectPackage } from "../src/routes/extract.js";
import type { PackageIdentity } from "../src/routes/types.js";

const DIR = resolve("test/fixtures/read/delegate");

function fact(verb: RequestFact["verb"], path: string, impl: string, file: string, line: number, provenance: { verb: Provenance; path: Provenance } = { verb: "literal", path: "literal" }): RequestFact {
  const site = { file, line };
  const shape = `${verb} ${path.replace(/\{[^}]*\}/g, "{}")}`;
  return {
    id: requestId({ site, verb, shape, impl }),
    verb,
    pathTemplate: path,
    shape,
    segments: [],
    prefixUnknown: false,
    query: [],
    body: ["email"],
    paramsOpen: false,
    method: impl,
    impl,
    site,
    via: [{ at: site, symbol: "this._client.post", rule: "sink:ts-client-verb" }],
    provenance,
    alternatives: 1,
    language: "ts",
    region: "customers",
  };
}

function node(callPath: string, requests: RequestFact[]): MethodNode {
  return { callPath, impl: callPath, params: [], requests: requests.map((request) => request.id), unread: 0 };
}

function sdk(label: string, pkg: PackageIdentity, requests: RequestFact[], methods: MethodNode[]): SdkModel {
  return {
    schema: "lockstep.sdk-model/v1",
    source: label,
    label,
    kind: "sdk",
    package: pkg,
    languages: ["ts"],
    requests,
    methods,
    unread: [],
    skipped: [],
    regions: [],
    graphShare: 1,
    sites: { graph: requests.length, package: requests.length, witnessedUnread: 0 },
    producers: ["evaluator"],
    stats: { files: 2, bytes: 200, ms: 1 },
    notes: [],
  };
}

const create = fact("POST", "/v1/customers", "Customers.create", "src/resources/customers.ts", 14);
const list = fact("GET", "/v1/customers", "Customers.list", "src/resources/customers.ts", 22);
const node_sdk = sdk("acme-node", { registry: "npm", name: "@acme/sdk", manifest: "package.json" }, [create, list], [node("customers.create", [create]), node("customers.list", [list])]);

describe("dependenciesOf", () => {
  it("reads every manifest kind at the root and one folder down, never examples", () => {
    expect(dependenciesOf(resolve(DIR, "manifests"))).toEqual(["@acme/sdk", "acme-dev", "acme-ruby", "acme_sdk", "black", "com.acme:acme-java", "httpx", "pytest", "react", "requests", "rich", "thor"]);
  });

  it("finds the sibling SDK package of a CLI in package.json, go.mod and requirements.txt", () => {
    expect(dependenciesOf(resolve(DIR, "acme-cli"))).toEqual(["@acme/sdk", "commander", "typescript"]);
    expect(dependenciesOf(resolve(DIR, "acme-go-cli"))).toEqual(["github.com/acme/acme-go/v3", "github.com/spf13/cobra", "golang.org/x/text"]);
    expect(dependenciesOf(resolve(DIR, "acme-py-cli"))).toEqual(["acme-sdk", "click"]);
  });

  it("names a Go sibling by its root go.mod: a vN folder is the current major version, a nested module is not the package", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-gomod-"));
    try {
      const write = (rel: string, text: string): void => {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), text);
      };
      // google/go-github's layout: the package at the root, an otel module beside it.
      write("go.mod", "module github.com/google/go-github/v92\n");
      write("otel/go.mod", "module github.com/google/go-github/otel/v92\n");
      expect(detectPackage(root)).toEqual({ registry: "go", name: "github.com/google/go-github/v92", manifest: "go.mod" });
      // A major-version folder over a root module.
      write("go.mod", "module github.com/acme/acme-go\n");
      write("v2/go.mod", "module github.com/acme/acme-go/v2\n");
      expect(detectPackage(root)).toEqual({ registry: "go", name: "github.com/acme/acme-go/v2", manifest: "v2/go.mod" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("spells one package one way across registries", () => {
    expect(packageKey("github.com/acme/acme-go/v3")).toBe(packageKey("github.com/acme/acme-go/v2"));
    expect(packageKey("Acme_SDK")).toBe(packageKey("acme-sdk"));
    expect(packageKey("@acme/sdk")).not.toBe(packageKey("acme-sdk"));
  });
});

describe("resolveDelegation", () => {
  it("resolves a CLI's client.customers.create() through the sibling SDK, with the call site in front of the via chain", () => {
    const root = resolve(DIR, "acme-cli");
    const out = resolveDelegation(listSourceFiles(root).files, dependenciesOf(root), [node_sdk]);
    expect(out).toMatchObject({ producer: "delegate", sibling: "acme-node" });
    expect(out.requests.map((request) => `${request.verb} ${request.pathTemplate}`)).toEqual(["POST /v1/customers", "GET /v1/customers"]);
    const first = out.requests[0]!;
    expect(first.via.length).toBeGreaterThanOrEqual(2);
    expect(first.via[0]).toEqual({ at: { file: "src/commands/customers.ts", line: 9 }, symbol: "client.customers.create", rule: "delegate:acme-node" });
    expect(first.via[1]).toEqual(create.via[0]);
    expect(first).toMatchObject({ site: { file: "src/commands/customers.ts", line: 9 }, impl: "customersCommand", provenance: create.provenance, body: ["email"], paramsOpen: false, language: "ts" });
    expect(first.method).toBeUndefined();
    expect(first.id).not.toBe(create.id);
  });

  it("lists a call on the SDK client that names no method of the sibling, and counts it as unread", () => {
    const root = resolve(DIR, "acme-cli");
    const out = resolveDelegation(listSourceFiles(root).files, dependenciesOf(root), [node_sdk]);
    expect(out.unresolved).toEqual([{ at: { file: "src/commands/customers.ts", line: 16 }, callPath: "client.customers.merge", sibling: "acme-node" }]);
    expect(out.unread).toMatchObject([{ site: { file: "src/commands/customers.ts", line: 16 }, reason: "unresolved-callee", callee: "client.customers.merge" }]);
  });

  it("resolves a Go CLI through a client built from the imported package, and a Python CLI through the module", () => {
    const goNew = fact("POST", "/v1/customers", "Customers.New", "customers.go", 30);
    const go = sdk("acme-go", { registry: "go", name: "github.com/acme/acme-go/v3", manifest: "go.mod" }, [goNew], [node("Customers.New", [goNew])]);
    const goRoot = resolve(DIR, "acme-go-cli");
    const goOut = resolveDelegation(listSourceFiles(goRoot).files, dependenciesOf(goRoot), [node_sdk, go]);
    expect(goOut.sibling).toBe("acme-go");
    expect(goOut.requests).toMatchObject([{ verb: "POST", pathTemplate: "/v1/customers", impl: "runCreate", site: { file: "cmd/customers.go", line: 12 }, language: "go" }]);
    const pyCreate = fact("POST", "/v1/customers", "Customer.create", "acme_sdk/customer.py", 9);
    const py = sdk("acme-python", { registry: "pypi", name: "acme-sdk", manifest: "pyproject.toml" }, [pyCreate], [node("Customer.create", [pyCreate])]);
    const pyRoot = resolve(DIR, "acme-py-cli");
    const pyOut = resolveDelegation(listSourceFiles(pyRoot).files, dependenciesOf(pyRoot), [py]);
    expect(pyOut.requests).toMatchObject([{ verb: "POST", impl: "create", via: [{ symbol: "acme_sdk.Customer.create", rule: "delegate:acme-python" }, { rule: "sink:ts-client-verb" }] }]);
  });

  it("delegates to nothing when the source does not depend on a sibling, and keeps a sibling's name guess marked", () => {
    const root = resolve(DIR, "acme-cli");
    expect(resolveDelegation(listSourceFiles(root).files, ["commander"], [node_sdk])).toEqual({ producer: "delegate", requests: [], unread: [], unresolved: [] });
    const guessed = fact("GET", "/v1/customers", "Customers.list", "src/resources/customers.ts", 22, { verb: "name-guess", path: "literal" });
    const sibling = sdk("acme-node", { registry: "npm", name: "@acme/sdk", manifest: "package.json" }, [create, guessed], [node("customers.create", [create]), node("customers.list", [guessed])]);
    const out = resolveDelegation(listSourceFiles(root).files, dependenciesOf(root), [sibling]);
    expect(out.requests.find((request) => request.verb === "GET")?.provenance.verb).toBe("name-guess");
    expect(out.unread.map((site) => site.reason).sort()).toEqual(["name-guess-only", "unresolved-callee"]);
  });

  it("counts a method the sibling could not read as unresolved", () => {
    const root = resolve(DIR, "acme-cli");
    const sibling = sdk("acme-node", { registry: "npm", name: "@acme/sdk", manifest: "package.json" }, [create], [node("customers.create", [create]), node("customers.list", [])]);
    const out = resolveDelegation(listSourceFiles(root).files, dependenciesOf(root), [sibling]);
    expect(out.requests).toHaveLength(1);
    expect(out.unresolved.map((entry) => entry.callPath)).toEqual(["client.customers.list", "client.customers.merge"]);
  });
});

describe("delegation through a sibling the reader read", () => {
  it("names each command of a Go CLI and gives it the sibling's request, with a via chain from the call site into the SDK", async () => {
    const { runRead } = await import("../src/commands/read.js");
    const result = await runRead({ source: resolve(DIR, "mercury-cli"), specs: [], claims: false, json: true, kind: "cli", siblings: [resolve(DIR, "mercury-go")] });
    const model = JSON.parse(result.stdout).model as SdkModel;
    const byId = new Map(model.requests.map((request) => [request.id, request]));
    const sent = (callPath: string): string[] => (model.methods.find((method) => method.callPath === callPath)?.requests ?? []).map((id) => `${byId.get(id)?.verb} ${byId.get(id)?.pathTemplate}`);
    expect(sent("mercury accounts list")).toEqual(["GET /accounts"]);
    expect(sent("mercury accounts get")).toEqual(["GET /account/{accountID}"]);
    const get = model.requests.find((request) => request.pathTemplate === "/account/{accountID}")!;
    expect(get.via.length).toBeGreaterThanOrEqual(2);
    expect(get.via[0]).toEqual({ at: { file: "pkg/cmd/account.go", line: 43 }, symbol: "client.Accounts.Get", rule: "delegate:github.com/MercuryTechnologies/mercury-go" });
    expect(get.via.slice(1).every((step) => step.at.file === "account.go")).toBe(true);
    expect(get).toMatchObject({ site: { file: "pkg/cmd/account.go", line: 43 }, impl: "handleAccountsGet", language: "go" });
    expect(get.provenance.verb).not.toBe("name-guess");
    // The sibling snippet has no card service: the call stays unresolved and is counted on its command, never guessed.
    expect(model.methods.find((method) => method.callPath === "mercury cards get")).toMatchObject({ requests: [], unread: 1 });
    expect(model.unread).toContainEqual(expect.objectContaining({ site: { file: "pkg/cmd/account.go", line: 49 }, callee: "client.Cards.Get", reason: "unresolved-callee" }));
    expect(model.notes).toContain("delegates to github.com/MercuryTechnologies/mercury-go; 1 call(s) on it unresolved");
  });
});

describe("a call into the company's own SDK that no sibling read", () => {
  // XeroAPI/xero-mcp-server@fb4a4bb8 sends its requests through xero-node; read without --sibling it was judged
  // on its two direct requests and every real operation came out a proven absence. The snippet keeps that shape:
  // a client built from either of two subclasses in one module, called through a namespace in another.
  const files = {
    "package.json": JSON.stringify({ name: "@acme/acme-mcp-server", dependencies: { "acme-node": "1.0.0", zod: "3.0.0" } }),
    "src/client.ts": [
      'import { AcmeClient } from "acme-node";',
      'import { z } from "zod";',
      "class TokenClient extends AcmeClient {",
      "  async refresh() {",
      '    return fetch("https://identity.acme.test/connect/token", { method: "POST" });',
      "  }",
      "}",
      "class BearerClient extends AcmeClient {}",
      "export const client = process.env.TOKEN ? new BearerClient({}) : new TokenClient({});",
      "export const schema = z.object({ id: z.string() });",
      "",
    ].join("\n"),
    "src/tools/widgets.ts": [
      'import { client } from "../client.js";',
      'import type { Widget } from "acme-node";',
      "export async function listWidgets(widgets: Widget[]) {",
      "  await client.refresh();",
      "  const page = await client.widgetsApi.getWidgets(client.tenantId);",
      "  return widgets.map((widget) => widget.id).concat(page.body.widgets.map((widget) => widget.id));",
      "}",
      "",
    ].join("\n"),
  };

  const server = {
    ...files,
    "src/index.ts": ['import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";', 'import { listWidgets } from "./tools/widgets.js";', 'const server = new McpServer({ name: "acme", version: "1" });', 'server.tool("list_widgets", "List widgets", {}, async () => listWidgets([]));', ""].join("\n"),
  };

  it("counts each call through the SDK client as an unread site and proves no absence, read as an MCP server or as a package with MCP tools", async () => {
    for (const [kind, source] of [["mcp", files], ["sdk", server]] as const) {
      const model = await readSnippetModel("ts", source, { kind });
      expect(model.unread.filter((site) => site.callee === "client.widgetsApi.getWidgets").map((site) => `${site.reason} ${site.site.file}:${site.site.line}`)).toEqual(["unresolved-callee src/tools/widgets.ts:5"]);
      // client.refresh is the source's own method, widgets.map a list method, z.object another company's package.
      expect(model.unread.map((site) => site.callee)).not.toEqual(expect.arrayContaining(["client.refresh"]));
      expect(model.unread.some((site) => /map|z\.object|z\.string/.test(site.callee))).toBe(false);
      expect(model.abstain).toBeDefined();
      expect(model.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^calls acme-node, the company's own SDK, 1 time\(s\); it was not read/)]));
    }
  });

  it("leaves a plain SDK that imports its company's package alone: it is read where it sends", async () => {
    const model = await readSnippetModel("ts", files, { kind: "sdk" });
    expect(model.unread.some((site) => site.snippet.includes("which was not read"))).toBe(false);
  });

  it("names a company dependency by a shared name part, never by a host, a generic word or the source itself", () => {
    expect(companyDependencies(["xero-node", "axios", "@modelcontextprotocol/sdk"], ["@xeroapi/xero-mcp-server", "XeroAPI__xero-mcp-server@fb4a4bb88e7095e99830314a517adae6bc58ffc2"])).toEqual(["xero-node"]);
    expect(companyDependencies(["github.com/google/go-github/v74", "github.com/mark3labs/mcp-go", "github.com/github/github-mcp-server"], ["github.com/github/github-mcp-server"])).toEqual(["github.com/google/go-github/v74"]);
    expect(companyDependencies(["@types/node", "typescript", "commander"], ["acme-cli"])).toEqual([]);
    // grafana-openapi-client-go is no company of go-openapi's.
    expect(companyDependencies(["github.com/go-openapi/runtime"], ["github.com/grafana/grafana-openapi-client-go"])).toEqual([]);
  });
});
