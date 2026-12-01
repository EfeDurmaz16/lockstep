import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ClassIR, Expr, FnIR, ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import { judgedRequests, type SdkModel } from "../src/read/model.js";
import { GO_SINKS } from "../src/read/sinks/go.js";
import { readSnippetModel, type SnippetFiles } from "./helpers/read.js";

// Lowering of Go to ProgramFacts with the pinned tree-sitter grammar, in process (no go toolchain).

async function lower(name: string): Promise<ProgramFacts> {
  const root = join(import.meta.dirname, "fixtures", "read", "go", name);
  const files = listSourceFiles(root, { languages: ["go"] }).files.filter((file) => file.language === "go");
  const lowered = await lowerTree("go", files);
  expect(lowered.grammarMissing).toBeUndefined();
  expect(lowered.facts.errors).toEqual([]);
  return lowered.facts;
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, entry: unknown) => (key === "at" ? undefined : entry))) as T;
}

function fn(facts: ProgramFacts, id: string): FnIR {
  const found = facts.fns.find((entry) => entry.id === id);
  if (!found) throw new Error(`no function ${id}; have ${facts.fns.map((entry) => entry.id).join(", ")}`);
  return found;
}

function cls(facts: ProgramFacts, id: string): ClassIR {
  const found = facts.classes.find((entry) => entry.id === id);
  if (!found) throw new Error(`no class ${id}; have ${facts.classes.map((entry) => entry.id).join(", ")}`);
  return found;
}

function assigned(f: FnIR, target: string): Array<FnIR["assigns"][number]> {
  return f.assigns.filter((entry) => entry.target === target);
}

function callTo(f: FnIR, name: string): Extract<Expr, { k: "call" }> | undefined {
  for (const { expr } of f.calls) if (expr.k === "call" && expr.callee.k === "field" && expr.callee.name === name) return expr;
  for (const { expr } of f.calls) if (expr.k === "call" && expr.callee.k === "var" && expr.callee.name === name) return expr;
  return undefined;
}

const self: Expr = { k: "var", name: "self", at: { file: "", line: 0 } };
const field = (obj: Expr, name: string): Expr => ({ k: "field", obj, name, at: { file: "", line: 0 } });
const lit = (v: string): Expr => ({ k: "lit", v, at: { file: "", line: 0 } });
const param = (index: number, name: string): Expr => ({ k: "param", index, name });
const local = (name: string): Expr => ({ k: "var", name, at: { file: "", line: 0 } });

describe("Go frontend: resend-go excerpt", () => {
  let facts: ProgramFacts;
  beforeAll(async () => {
    facts = await lower("resend");
  });

  it("reads the variadic inboxPath helper and its range loop as a loopJoin over the variadic parameter", () => {
    const helper = fn(facts, "inboxes.go#inboxPath");
    expect(helper.visibility).toBe("private");
    expect(helper.owner).toBeUndefined();
    expect(plain(helper.params)).toEqual([
      { name: "inboxId", index: 0, variadic: false, keyword: false, type: "string" },
      { name: "segments", index: 1, variadic: true, keyword: false, type: "string" },
    ]);
    const escape = (arg: Expr): Expr => ({ k: "call", callee: field(local("url"), "PathEscape"), args: [{ value: arg }], at: { file: "", line: 0 } });
    expect(plain(helper.assigns.map((entry) => [entry.target, entry.value]))).toEqual(
      plain([
        ["path", { k: "concat", parts: [lit("inboxes/"), escape(param(0, "inboxId"))] }],
        ["path", { k: "loopJoin", seed: local("path"), each: escape(local("segment")), over: param(1, "segments"), sep: "/" }],
      ]),
    );
    expect(plain(helper.returns)).toEqual([{ k: "var", name: "path" }]);
  });

  it("reads a method call with http.MethodGet and inboxPath(id, \"labels\") through the receiver as self", () => {
    const list = fn(facts, "inbox_labels.go#InboxLabelsSvcImpl.ListWithContext");
    expect(list).toMatchObject({ owner: "InboxLabelsSvcImpl", visibility: "public" });
    expect(list.params.map((entry) => entry.name)).toEqual(["ctx", "inboxId"]);
    const request = callTo(list, "NewRequest")!;
    expect(plain(request.callee)).toEqual(plain(field(field(self, "client"), "NewRequest")));
    expect(plain(request.args)).toEqual(
      plain([
        { value: param(0, "ctx") },
        { value: lit("GET") },
        { value: { k: "call", callee: local("inboxPath"), args: [{ value: param(1, "inboxId") }, { value: lit("labels") }], at: { file: "", line: 0 } } },
        { value: { k: "null" } },
      ]),
    );
    expect(plain(assigned(list, "resp")[0]!.value)).toEqual({ k: "new", type: "ListInboxLabelsResponse", args: [] });
    expect(list.calls.some((call) => call.expr.k === "new")).toBe(false);
  });

  it("reads http.NewRequestWithContext in Client.NewRequest with the method and URL it is handed", () => {
    const make = fn(facts, "resend.go#Client.NewRequest");
    expect(make.params.map((entry) => [entry.name, entry.index])).toEqual([
      ["ctx", 0],
      ["method", 1],
      ["path", 2],
      ["params", 3],
    ]);
    expect(plain(assigned(make, "u")[0]!.value)).toEqual(plain({ k: "call", callee: field(field(self, "BaseURL"), "Parse"), args: [{ value: param(2, "path") }], at: { file: "", line: 0 } }));
    const send = callTo(make, "NewRequestWithContext")!;
    expect(plain(send.callee)).toEqual(plain(field(local("http"), "NewRequestWithContext")));
    expect(plain(send.args)).toEqual(
      plain([{ value: param(0, "ctx") }, { value: param(1, "method") }, { value: { k: "call", callee: field(local("u"), "String"), args: [], at: { file: "", line: 0 } } }, { value: local("body") }]),
    );
    expect(facts.imports.filter((entry) => entry.file === "resend.go").map((entry) => [entry.local, entry.from])).toContainEqual(["http", "net/http"]);
  });

  it("gives the client struct the services its constructor builds, and lists methods by receiver type", () => {
    const client = cls(facts, "resend.go#Client");
    expect(plain(client.fields)).toEqual([
      { name: "client", type: "http.Client" },
      { name: "BaseURL", type: "url.URL", value: { k: "call", callee: { k: "field", obj: { k: "var", name: "url" }, name: "Parse" }, args: [{ value: { k: "var", name: "defaultBaseURL" } }] } },
      { name: "Emails", type: "EmailsSvcImpl", value: { k: "new", type: "EmailsSvcImpl", args: [{ name: "client", value: { k: "var", name: "c" } }] } },
      { name: "Inboxes", type: "InboxesSvcImpl", value: { k: "new", type: "InboxesSvcImpl", args: [{ name: "client", value: { k: "var", name: "c" } }] } },
    ]);
    expect(client.methods).toEqual(["resend.go#Client.NewRequest"]);
    expect(plain(cls(facts, "inboxes.go#InboxesSvcImpl").fields.find((entry) => entry.name === "Labels"))).toEqual({
      name: "Labels",
      type: "InboxLabelsSvc",
      value: { k: "new", type: "InboxLabelsSvcImpl", args: [{ name: "client", value: { k: "var", name: "c" } }] },
    });
    expect(cls(facts, "inbox_labels.go#InboxLabelsSvcImpl").methods).toEqual(["inbox_labels.go#InboxLabelsSvcImpl.ListWithContext"]);
    expect(facts.entry.names).toMatchObject({ Client: "resend.go#Client", NewCustomClient: "resend.go#NewCustomClient" });
    expect(facts.entry.names).not.toHaveProperty("inboxPath");
  });
});

describe("Go frontend: brevo-go excerpt (swagger-codegen)", () => {
  let facts: ProgramFacts;
  beforeAll(async () => {
    facts = await lower("brevo");
  });

  it("reads localVarHttpMethod = strings.ToUpper(\"Get\") as the verb GET and the path from the client's base path", () => {
    const get = fn(facts, "lib/api_account.go#AccountApiService.GetAccount");
    expect(plain(assigned(get, "localVarHttpMethod")[0]!.value)).toEqual({ k: "lit", v: "GET" });
    expect(plain(assigned(get, "localVarPath")[0]!.value)).toEqual(plain({ k: "concat", parts: [field(field(field(self, "client"), "cfg"), "BasePath"), lit("/account")] }));
    const prepare = callTo(get, "prepareRequest")!;
    expect(plain(prepare.args.slice(0, 3))).toEqual(plain([{ value: param(0, "ctx") }, { value: local("localVarPath") }, { value: local("localVarHttpMethod") }]));
    expect(cls(facts, "lib/api_account.go#AccountApiService")).toMatchObject({ bases: ["service"], methods: ["lib/api_account.go#AccountApiService.GetAccount"] });
  });

  it("reads the path parameter replacement with fmt.Sprintf as a printf fmt", () => {
    const info = fn(facts, "lib/api_contacts.go#ContactsApiService.GetContactInfo");
    const paths = assigned(info, "localVarPath");
    expect(paths).toHaveLength(2);
    expect(plain(paths[1]!.value)).toEqual(
      plain({
        k: "call",
        callee: field(local("strings"), "Replace"),
        args: [
          { value: local("localVarPath") },
          { value: { k: "concat", parts: [lit("{"), lit("identifier"), lit("}")] } },
          { value: { k: "fmt", style: "printf", template: lit("%v"), args: [{ value: param(1, "identifier") }] } },
          { value: { k: "num", v: -1 } },
        ],
        at: { file: "", line: 0 },
      }),
    );
  });

  it("reads prepareRequest's http.NewRequest with the method parameter, through a local that shadows the url package", () => {
    const prepare = fn(facts, "lib/client.go#APIClient.prepareRequest");
    expect(prepare.params.map((entry) => entry.name)).toEqual(["ctx", "path", "method", "postBody", "headerParams", "queryParams", "formParams", "fileName", "fileBytes"]);
    const sends = prepare.calls.filter((call) => call.expr.k === "call" && call.expr.callee.k === "field" && call.expr.callee.name === "NewRequest");
    expect(sends).toHaveLength(2);
    for (const { expr } of sends) {
      expect(expr.k === "call" ? plain(expr.args.slice(0, 2)) : []).toEqual(plain([{ value: param(2, "method") }, { value: { k: "call", callee: field(local("url"), "String"), args: [], at: { file: "", line: 0 } } }]));
    }
    const writes = assigned(prepare, "localVarRequest");
    expect(new Set(writes.map((entry) => entry.branch)).size).toBe(1);
    expect(writes.map((entry) => entry.arm)).toEqual([0, 1]);
  });
});

describe("Go frontend: shapes (synthetic)", () => {
  let facts: ProgramFacts;
  beforeAll(async () => {
    facts = await lower("shapes");
  });

  it("records imports with aliases and the names Go binds by default", () => {
    expect(facts.imports.filter((entry) => entry.file === "client.go").map((entry) => [entry.local, entry.from])).toEqual([
      ["context", "context"],
      ["fmt", "fmt"],
      ["nethttp", "net/http"],
      ["strings", "strings"],
      ["resty", "github.com/go-resty/resty/v2"],
      ["paths", "github.com/example/widgets-go/v2/internal/paths"],
      ["yaml", "gopkg.in/yaml.v3"],
    ]);
  });

  it("reads const blocks: typed constants as an enum, iota as numbers, and package constants", () => {
    expect(facts.enums).toEqual([{ id: "client.go#Kind", name: "Kind", file: "client.go", members: { KindA: "a", KindB: "b" } }]);
    expect(plain([facts.constants["client.go#LevelLow"], facts.constants["client.go#LevelMid"], facts.constants["client.go#LevelHigh"]])).toEqual([
      { k: "num", v: 0 },
      { k: "num", v: 1 },
      { k: "num", v: 2 },
    ]);
    expect(plain(facts.constants["client.go#basePath"])).toEqual({ k: "lit", v: "/v1" });
  });

  it("reads struct fields, embedded types as bases, named types, and methods from every file of the package", () => {
    const service = cls(facts, "client.go#Service");
    expect(service.bases).toEqual(["Base"]);
    expect(plain(service.fields)).toEqual([
      { name: "client", type: "Client" },
      { name: "Name", type: "string" },
      { name: "Label", type: "string" },
    ]);
    expect(service.methods).toEqual(["client.go#Service.Get", "client.go#Service.Resty", "client.go#Service.joined", "other.go#Service.Delete", "other.go#Service.withClosure"]);
    // A function literal in a method keeps the receiver as self and the owner, and is not a method.
    const closure = facts.fns.find((entry) => entry.id.startsWith("other.go#Service.withClosure.<lambda:"))!;
    expect(closure.owner).toBe("Service");
    expect(plain(closure.returns)).toEqual(plain([field(self, "Name")]));
    expect(cls(facts, "client.go#Alias").bases).toEqual(["service"]);
    expect(plain(cls(facts, "other.go#Client").fields)).toEqual([{ name: "Widgets", type: "Service", value: { k: "new", type: "Service", args: [{ name: "client", value: { k: "var", name: "c" } }] } }]);
    expect(fn(facts, "other.go#Client.unnamed")).toMatchObject({ owner: "Client", visibility: "private", params: [] });
    expect(Object.keys(facts.entry.names).sort()).toEqual(["Alias", "Base", "Client", "NewClient", "Service"]);
  });

  it("reads fmt.Sprintf, an aliased net/http MethodGet, an if/else-if/else chain and a switch", () => {
    const get = fn(facts, "client.go#Service.Get");
    const paths = assigned(get, "path");
    expect(plain(paths[0]!.value)).toEqual(plain({ k: "fmt", style: "printf", template: lit("/widgets/%s/%v"), args: [{ value: param(1, "id") }, { value: param(2, "kind") }] }));
    expect(paths.slice(1).map((entry) => entry.arm)).toEqual([0, 1, 2]);
    expect(new Set(paths.slice(1).map((entry) => entry.branch)).size).toBe(1);
    const methods = assigned(get, "method");
    expect(plain(methods.map((entry) => entry.value))).toEqual([
      { k: "lit", v: "GET" },
      { k: "lit", v: "POST" },
      { k: "lit", v: "DELETE" },
    ]);
    expect(methods.slice(1).map((entry) => entry.arm)).toEqual([0, 1]);
    expect(methods[1]!.branch).not.toBe(paths[1]!.branch);
    expect(plain(assigned(get, "parts").map((entry) => [entry.value, entry.append ?? false]))).toEqual([
      [{ k: "arr", items: [{ k: "lit", v: "x" }] }, false],
      [{ k: "arr", items: [param(1, "id")] }, true],
      [{ k: "arr", items: [{ k: "lit", v: "y" }] }, true],
    ]);
    expect(plain(assigned(get, "query")[0]!.value)).toEqual({ k: "obj", entries: [{ key: "limit", value: { k: "lit", v: "10" } }], spreads: [] });
    const send = callTo(get, "NewRequestWithContext")!;
    expect(plain(send.args)).toEqual(plain([{ value: param(0, "ctx") }, { value: local("method") }, { value: local("path") }, { value: { k: "null" } }]));
  });

  it("reads a resty chain, and path = path + \"/\" + s in a range loop as a loopJoin", () => {
    const resty = fn(facts, "client.go#Service.Resty");
    const post = callTo(resty, "Post")!;
    expect(plain(post.args)).toEqual(plain([{ value: { k: "call", callee: field(local("paths"), "Widget"), args: [{ value: param(0, "id") }], at: { file: "", line: 0 } } }]));
    expect(post.callee.k === "field" && post.callee.obj.k === "call").toBe(true);
    const joined = fn(facts, "client.go#Service.joined");
    expect(plain(assigned(joined, "path")[1]!.value)).toEqual({ k: "loopJoin", seed: { k: "var", name: "path" }, each: { k: "var", name: "segment" }, over: param(0, "segments"), sep: "/" });
  });
});

describe("Go sink rows", () => {
  it("are manual rows with unique ids and receivers that compile", () => {
    const ids = GO_SINKS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of GO_SINKS) {
      expect(row).toMatchObject({ language: "go", provenance: "manual" });
      expect(row.receiver !== undefined && row.method !== undefined).toBe(true);
      expect(row.generator !== undefined || row.requiresImport !== undefined).toBe(true);
      expect(() => new RegExp(row.receiver!)).not.toThrow();
    }
  });

  it("cover net/http, resty and the generated runtimes of design 3.3, SDK runtimes first", () => {
    const byId = new Map(GO_SINKS.map((row) => [row.id, row]));
    expect(byId.get("go/net-http.NewRequest")).toMatchObject({ receiver: "^net/http$", method: "NewRequest", requiresImport: "net/http", verb: { arg: 0 }, url: { arg: 1 }, body: { arg: 2 } });
    expect(byId.get("go/net-http.NewRequestWithContext")).toMatchObject({ verb: { arg: 1 }, url: { arg: 2 }, body: { arg: 3 } });
    for (const helper of ["Get", "Head", "Post", "PostForm"]) expect(byId.has(`go/net-http.${helper}`), helper).toBe(true);
    expect(byId.get("go/net-http.Client.Get")!.receiver).toBe("^(http\\.Client|DefaultClient|httpClient|HTTPClient|HttpClient|hc|http)$");
    expect(byId.get("go/resty-v2.Post")).toMatchObject({ requiresImport: "github.com/go-resty/resty/v2", verb: { const: "POST" }, url: { arg: 0 } });
    expect(new RegExp(byId.get("go/resty-v2.Post")!.receiver!).test("SetBody")).toBe(true);
    expect(byId.get("go/stainless.requestconfig.ExecuteNewRequest")).toMatchObject({ generator: "stainless", verb: { arg: 1 }, url: { arg: 2 } });
    expect(byId.get("go/swagger-codegen.prepareRequest")).toMatchObject({ generator: "swagger-codegen", verb: { arg: 2 }, url: { arg: 1 } });
    expect(byId.get("go/go-swagger.Submit")).toMatchObject({ verb: { option: { arg: 0, key: "Method" } }, url: { option: { arg: 0, key: "PathPattern" } } });
    const firstLibrary = GO_SINKS.findIndex((row) => row.generator === undefined);
    expect(GO_SINKS.slice(firstLibrary).every((row) => row.generator === undefined)).toBe(true);
  });

  it("name a method by its plain name: the call graph matches it whole (read-callgraph.test.ts), so NewRequest does not bind NewRequestWithContext", () => {
    const byId = new Map(GO_SINKS.map((row) => [row.id, row]));
    expect(byId.get("go/net-http.NewRequest")!.method).toBe("NewRequest");
    expect(byId.get("go/net-http.NewRequestWithContext")!.method).toBe("NewRequestWithContext");
    expect(byId.get("go/net-http.Post")!.method).toBe("Post");
    expect(byId.get("go/swagger-codegen.prepareRequest")!.method).toBe("prepareRequest");
  });

  it("read hashicorp/go-retryablehttp's package functions, and a field named http of type *http.Client", async () => {
    // Synthetic: the two receivers the rows name (retryablehttp.NewRequest is what gitlab client-go sends with).
    const facts = await readSnippetModel("go", {
      "client.go": [
        "package acme",
        "",
        'import (\n\t"net/http"\n\n\t"github.com/hashicorp/go-retryablehttp"\n)',
        "",
        "type Client struct {\n\thttp *http.Client\n}",
        "",
        'func (c *Client) Projects() error {\n\treq, err := retryablehttp.NewRequest(http.MethodGet, "https://gitlab.example.com/api/v4/projects", nil)\n\t_ = req\n\treturn err\n}',
        "",
        'func (c *Client) Health() error {\n\t_, err := c.http.Get("https://api.example.com/health")\n\treturn err\n}',
        "",
      ].join("\n"),
    });
    expect(shapesOf(facts)).toEqual(["GET /api/v4/projects", "GET /health"]);
    expect(facts.unread).toEqual([]);
  });
});

/** Every file under a fixture folder, by path relative to it. */
function fixtureFiles(name: string): SnippetFiles {
  const root = join(import.meta.dirname, "fixtures", "read", "go", name);
  const files: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(root, path)] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return files;
}

function shapesOf(model: SdkModel): string[] {
  return [...new Set(judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate}`))].sort();
}

function unreadOf(model: SdkModel): string[] {
  return model.unread.map((site) => `${site.reason} ${site.callee} ${site.site.file}:${site.site.line}`);
}

// Each case reads an excerpt with readSdk, the old extractors off for Go (design 5.5 step 4b.4).
describe("Go read: idioms of real SDKs, end to end", () => {
  it("resend-go: NewRequestWithContext, the variadic inboxPath(id, \"labels\"), and the base URL through url.Parse, Parse and String", async () => {
    // The url.Parse, (*url.URL).Parse and String folds are the evaluator's builtins (src/read/eval/values.ts).
    const model = await readSnippetModel("go", fixtureFiles("resend"));
    const facts = judgedRequests(model);
    expect(shapesOf(model)).toEqual(["GET /inboxes/{inboxId}/labels"]);
    expect(facts[0]).toMatchObject({ prefixUnknown: false, impl: "InboxLabelsSvcImpl.ListWithContext", site: { file: "resend.go" } });
    expect(facts[0]!.via.map((step) => step.rule)).toContain("go/net-http.NewRequestWithContext");
  });

  it("brevo-go (swagger-codegen): the local verb strings.ToUpper(\"Get\") through prepareRequest, with no pack and no runtime row", async () => {
    // The fixture has no generator files, so neither the swagger-codegen pack nor its prepareRequest row
    // applies: the evaluator follows prepareRequest's own http.NewRequest, past url.RawQuery = ....
    const model = await readSnippetModel("go", fixtureFiles("brevo"));
    expect(model.generator).toBeUndefined();
    expect(shapesOf(model)).toEqual(["GET /account"]);
    expect(judgedRequests(model).every((fact) => fact.provenance.verb === "summary" && fact.impl === "AccountApiService.GetAccount")).toBe(true);
    expect(model.unread).toEqual([]);
  });

  it("workos-go: strings.TrimRight(baseURL, \"/\") + path, and the map delete that is not DELETE", async () => {
    const model = await readSnippetModel("go", fixtureFiles("workos"));
    expect(shapesOf(model)).toEqual(["POST /portal/generate_link", "POST /portal/revoke_link"]);
    expect(judgedRequests(model).every((fact) => !fact.prefixUnknown)).toBe(true);
    expect(unreadOf(model).filter((site) => site.includes("delete"))).toEqual([]);
  });

  it("stytch-go: a call through the stytch.Client interface of another package, and the leading-slash guard", async () => {
    // C stytch.Client reaches DefaultClient.NewRequest (its one implementation) across the module import
    // github.com/stytchauth/stytch-go/v18/stytch; `if !strings.HasPrefix(p, "/") { p = "/" + p }` adds no slash.
    const model = await readSnippetModel("go", fixtureFiles("stytch"));
    expect(shapesOf(model)).toEqual(["DELETE /v1/b2b/organizations/{OrganizationID}/members/{MemberID}"]);
    expect(judgedRequests(model)[0]!.impl).toBe("OrganizationsMembersClient.Delete");
  });

  it("an import of the module's own package names that folder, even when another folder has a type of the same name", async () => {
    // Synthetic: github.com/acme/widgets-go/v3/sdk is the folder sdk of the module github.com/acme/widgets-go/v3
    // (the /v3 suffix keeps the import path's last two segments from naming a folder), and both sdk and
    // legacy define Client.
    const send = (pkg: string, path: string): string =>
      `package ${pkg}\n\nimport "net/http"\n\ntype Client struct{}\n\nfunc (c *Client) get() error {\n\t_, err := http.NewRequest(http.MethodGet, "https://api.acme.dev${path}", nil)\n\treturn err\n}\n`;
    const model = await readSnippetModel("go", {
      "sdk/client.go": send("sdk", "/v3/widgets"),
      "legacy/client.go": send("legacy", "/v1/widgets"),
      "legacy/extra/extra.go": "package extra\n",
      "widgets/service.go":
        'package widgets\n\nimport (\n\t"github.com/acme/widgets-go/v3/legacy/extra"\n\t"github.com/acme/widgets-go/v3/sdk"\n)\n\ntype Service struct {\n\tc sdk.Client\n}\n\nfunc (s *Service) List() error { _ = extra.X; return s.c.get() }\n',
    });
    // sdk's get is private and called, so Service.List emits what it sends (legacy's get, called by nothing, emits its own).
    expect(judgedRequests(model).filter((fact) => fact.impl === "Service.List").map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /v3/widgets"]);
  });

  it("Go's predeclared delete(m, k) is a map operation: a package that only deletes keys is no generic client", async () => {
    // The two shapes of workos-go jwks_cache.go:126 and gitlab client-go issues.go:188, written down.
    const model = await readSnippetModel("go", { "x.go": "package x\n\nfunc Evict(entries map[string]string, oldestURL string) {\n\tdelete(entries, oldestURL)\n}\n\nfunc (s *S) Drop(id string) {\n\tdelete(s.cache, id)\n}\n" });
    expect(model.unread).toEqual([]);
    expect(model.abstain?.code).toBe("no-http-sites");
  });

  it("gitlab client-go: var _ I = (*T)(nil) is a conversion, not a call to a transport", async () => {
    // Excerpt of gitlab.com/gitlab-org/api/client-go at 7b246fcff96a25667e74a7f9ab944730c70f6210, Apache-2.0.
    // access_requests.go lines 17 and 105-114 (the interface methods are cut).
    const model = await readSnippetModel("go", {
      "access_requests.go": [
        "package gitlab",
        "",
        "type (",
        "\tAccessRequestsServiceInterface interface {",
        "\t\tListProjectAccessRequests(pid any) error",
        "\t}",
        "",
        "\tAccessRequestsService struct {",
        "\t\tclient *Client",
        "\t}",
        ")",
        "",
        "var _ AccessRequestsServiceInterface = (*AccessRequestsService)(nil)",
        "",
      ].join("\n"),
    });
    expect(model.unread).toEqual([]);
  });
});

// The Go cases of test/routes.test.ts and test/routes-real-styles.test.ts, read with readSnippet instead of
// the old lexical extractor. Same expected verb and path; differences are listed in each case.
describe("Go read: the Go cases of the routes tests", () => {
  const fleet = (): SnippetFiles => {
    const dir = join(import.meta.dirname, "fixtures", "fleet", "go");
    return { "go.mod": readFileSync(join(dir, "go.mod"), "utf8"), "formo.go": readFileSync(join(dir, "formo.go"), "utf8") };
  };

  it("reads a verb-literal transport, strconv concatenation, Sprintf through a local, and http.MethodX (routes.test.ts)", async () => {
    const model = await readSnippetModel("go", fleet());
    expect(judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual([
      "GET /user",
      "GET /user/forms",
      "GET /user/history",
      "GET /user/logout",
      "GET /form/{formID}",
      "GET /form/{formID}/questions",
      "POST /form/{formID}/webhooks",
      "DELETE /form/{formID}",
      "GET /user/report/{reportID}",
    ]);
    // The old extractors also judged this source (routes-real-styles.test.ts: level high).
    expect(model.abstain).toBeUndefined();
  });

  it("ignores a header lookup and reads the package identity (routes.test.ts)", async () => {
    const model = await readSnippetModel("go", fleet());
    expect(judgedRequests(model).some((fact) => fact.impl.endsWith("headerValue"))).toBe(false);
    expect(model.package).toMatchObject({ registry: "go", name: "github.com/formo/formo-go" });
    // Not kept: the old extractor listed query ["offset", "limit"] on /user/forms from the map literal handed to
    // executeHttpRequest, which never puts it on the request. The reader reads what the request carries.
    expect(judgedRequests(model).find((fact) => fact.pathTemplate === "/user/forms")!.query).toEqual([]);
  });

  it("does not read a route out of a comment (routes.test.ts)", async () => {
    // The old extractor read c.http.Get("/real") on a receiver of no declared type by the method name; here
    // no sink row binds it (no net/http import, no type), so it is listed unread instead.
    const bare = await readSnippetModel("go", { "x.go": 'package x\n// client.Get("/commented")\nfunc (c C) A() { c.http.Get("/real") }\n/* c.http.Get("/block") */' });
    expect(shapesOf(bare)).toEqual([]);
    expect(bare.unread.map((site) => `${site.callee} ${site.site.line}`)).toEqual(["self.http.Get 3"]);
    const typed = await readSnippetModel("go", {
      "x.go": 'package x\n\nimport "net/http"\n\ntype C struct{ http *http.Client }\n\n// client.Get("/commented")\nfunc (c C) A() { c.http.Get("/real") }\n/* c.http.Get("/block") */',
    });
    expect(shapesOf(typed)).toEqual(["GET /real"]);
  });

  it("does not read a server route registration as a client call (routes-real-styles.test.ts)", async () => {
    const model = await readSnippetModel("go", { "x.go": 'func routes(r *chi.Mux) {\n\tr.Get("/health", func(w http.ResponseWriter, req *http.Request) {})\n}\n' });
    expect(judgedRequests(model)).toEqual([]);
  });

  it("reports a request built into a local before a verb-named send (routes-real-styles.test.ts, mailgun-go domains.go)", async () => {
    const model = await readSnippetModel("go", {
      "x.go": 'package mailgun\n\nfunc (mg *Client) DeleteDomain(ctx context.Context, domain string) error {\n\tr := newHTTPRequest(generateApiUrl(mg, 3, domainsEndpoint) + "/" + domain)\n\tr.setClient(mg.HTTPClient())\n\t_, err := makeDeleteRequest(ctx, r)\n\treturn err\n}\n',
    });
    expect(judgedRequests(model)).toEqual([]);
    // The old extractor named one site (dynamic-path makeDeleteRequest at line 6); the evaluator lists the calls
    // it cannot bind that look like a transport, starting with newHTTPRequest, where the request is built.
    expect(unreadOf(model)).toContain("unresolved-callee newHTTPRequest x.go:4");
  });
});

// Landing B recall stage: one case per cause that kept the Go frontend below the old extractors, each a trimmed
// copy of the named files of a non-held-out clone (the shapes kept, the bodies cut).
describe("Go recall causes with the old extractors off (landing B)", () => {
  // stripe/stripe-go@2e403fa4 (MIT): stripe.go (Backend, BackendImplementation, UsageBackend, FormatURLPath),
  // iter.go (GetIter keeps the query and calls it from Next), account/client.go (Client.Del, Client.List).
  const stripe: SnippetFiles = {
    "go.mod": "module github.com/stripe/stripe-go/v87\n",
    "stripe.go": [
      "package stripe",
      "",
      'import (\n\t"fmt"\n\t"net/http"\n\t"net/url"\n)',
      "",
      "type Backend interface {\n\tCall(method, path, key string) error\n}",
      "",
      "type BackendImplementation struct {\n\tURL string\n}",
      "",
      "func (s *BackendImplementation) Call(method, path, key string) error {\n\t_, err := http.NewRequest(method, s.URL+path, nil)\n\treturn err\n}",
      "",
      "// UsageBackend forwards to the Backend it holds: a decorator, not the implementation.",
      "type UsageBackend struct {\n\tB Backend\n}",
      "",
      "func (u *UsageBackend) Call(method, path, key string) error {\n\treturn u.B.Call(method, path, key)\n}",
      "",
      "func FormatURLPath(format string, params ...string) string {\n\tuntypedParams := make([]interface{}, len(params))\n\tfor i, param := range params {\n\t\tuntypedParams[i] = interface{}(url.PathEscape(param))\n\t}\n\treturn fmt.Sprintf(format, untypedParams...)\n}",
      "",
      "type Query func() error",
      "",
      "type Iter struct {\n\tquery Query\n}",
      "",
      "func GetIter(query Query) *Iter {\n\treturn &Iter{query: query}\n}",
      "",
      "func (it *Iter) Next() error {\n\treturn it.query()\n}",
      "",
    ].join("\n"),
    // The form import names the module path the frontend resolves stripe-go/v87 against (it does not read go.mod).
    "form/form.go": "package form\n\ntype Values struct{}\n",
    "account/client.go": [
      "package account",
      "",
      'import (\n\t"net/http"\n\n\tstripe "github.com/stripe/stripe-go/v87"\n\t"github.com/stripe/stripe-go/v87/form"\n)',
      "",
      "type Client struct {\n\tB   stripe.Backend\n\tKey string\n}",
      "",
      'func (c Client) Del(id string) error {\n\tpath := stripe.FormatURLPath("/v1/accounts/%s", id)\n\t_ = form.Values{}\n\treturn c.B.Call(http.MethodDelete, path, c.Key)\n}',
      "",
      'func (c Client) List() *stripe.Iter {\n\treturn stripe.GetIter(func() error {\n\t\treturn c.B.Call(http.MethodGet, "/v1/accounts", c.Key)\n\t})\n}',
      "",
    ].join("\n"),
  };

  it("reads stripe-go through the one Backend implementation, a printf spread of the caller's ids, and the query GetIter keeps", async () => {
    const model = await readSnippetModel("go", stripe);
    expect(shapesOf(model)).toEqual(["DELETE /v1/accounts/{untypedParams}", "GET /v1/accounts"]);
  });

  it("reads coinbase core-go's HttpGet and HttpPost helpers by their reviewed sink rows (coinbase/prime-sdk-go@2800954f, Apache-2.0)", async () => {
    // client/http.go forwards to github.com/coinbase/core-go; activities/get_activity.go calls client.HttpGet(ctx, s.client, path, ...).
    const model = await readSnippetModel("go", {
      "go.mod": "module github.com/coinbase/prime-sdk-go\n",
      "client/http.go": [
        "package client",
        "",
        'import (\n\t"context"\n\n\t"github.com/coinbase/core-go"\n)',
        "",
        "func HttpGet(ctx context.Context, cl core.RestClient, path, query string, response interface{}) error {\n\treturn core.HttpGet(ctx, cl, path, query, nil, nil, response, nil, nil)\n}",
        "",
        "func HttpPost(ctx context.Context, cl core.RestClient, path, query string, request, response interface{}) error {\n\treturn core.HttpPost(ctx, cl, path, query, nil, request, response, nil, nil)\n}",
        "",
      ].join("\n"),
      "activities/get_activity.go": [
        "package activities",
        "",
        'import (\n\t"context"\n\t"fmt"\n\n\t"github.com/coinbase/prime-sdk-go/client"\n\t"github.com/coinbase/core-go"\n)',
        "",
        "type Service struct {\n\tclient core.RestClient\n}",
        "",
        'func (s *Service) GetActivity(ctx context.Context, portfolioID, id string) error {\n\tpath := fmt.Sprintf("/portfolios/%s/activities/%s", portfolioID, id)\n\treturn client.HttpGet(ctx, s.client, path, "", nil)\n}',
        "",
        'func (s *Service) CreateOrder(ctx context.Context, portfolioID string, body interface{}) error {\n\tpath := fmt.Sprintf("/portfolios/%s/order", portfolioID)\n\treturn client.HttpPost(ctx, s.client, path, "", body, nil)\n}',
        "",
      ].join("\n"),
    });
    expect(shapesOf(model)).toEqual(["GET /portfolios/{portfolioID}/activities/{id}", "POST /portfolios/{portfolioID}/order"]);
  });

  it("resolves a path through url.Parse and base.ResolveReference(&url.URL{Path: p.Path}) (superfly/fly-go@8fa65b43 flaps/flaps.go, Apache-2.0)", async () => {
    // OLD (165eb7c7): `newPath.Path` of a parsed URL and the url.URL literal were unknown, so every flaps request
    // was a dynamic-path site and 57 routes were read only by the old extractor.
    const model = await readSnippetModel("go", {
      "go.mod": "module github.com/superfly/fly-go\n",
      "flaps/flaps.go": [
        "package flaps",
        "",
        'import (\n\t"context"\n\t"fmt"\n\t"net/http"\n\t"net/url"\n)',
        "",
        "type Client struct {\n\tbaseUrl    *url.URL\n\thttpClient *http.Client\n}",
        "",
        "func (f *Client) urlFromBaseUrl(pathAndQueryString string) (*url.URL, error) {\n\tnewUrl := *f.baseUrl\n\tnewPath, err := url.Parse(pathAndQueryString)\n\tif err != nil {\n\t\treturn nil, err\n\t}\n\treturn newUrl.ResolveReference(&url.URL{\n\t\tPath:     newPath.Path,\n\t\tRawPath:  newPath.RawPath,\n\t\tRawQuery: newPath.RawQuery,\n\t}), nil\n}",
        "",
        'func (f *Client) NewRequest(ctx context.Context, method, path string) (*http.Request, error) {\n\ttargetEndpoint, err := f.urlFromBaseUrl(fmt.Sprintf("/v1%s", path))\n\tif err != nil {\n\t\treturn nil, err\n\t}\n\treturn http.NewRequestWithContext(ctx, method, targetEndpoint.String(), nil)\n}',
        "",
        'func (f *Client) GetApp(ctx context.Context, name string) error {\n\t_, err := f.NewRequest(ctx, http.MethodGet, fmt.Sprintf("/apps/%s", name))\n\treturn err\n}',
        "",
      ].join("\n"),
    });
    expect(shapesOf(model)).toEqual(["GET /v1/apps/{name}"]);
  });

  it("does not take a conversion to a package type for an unread call (vellum-ai/vellum-client-go@7b5a98b8, MIT, Fern)", async () => {
    // ad_hoc.go UnmarshalJSON: `*f = FulfilledAdHocExecutePromptEvent(unmarshaler.embed)` converts, it calls nothing.
    const model = await readSnippetModel("go", {
      "go.mod": "module github.com/vellum-ai/vellum-client-go\n",
      "ad_hoc.go": [
        "package vellumclientgo",
        "",
        'import "encoding/json"',
        "",
        "type FulfilledAdHocExecutePromptEvent struct {\n\tExecutionId string\n}",
        "",
        "func (f *FulfilledAdHocExecutePromptEvent) UnmarshalJSON(data []byte) error {\n\ttype embed FulfilledAdHocExecutePromptEvent\n\tvar unmarshaler = struct {\n\t\tembed\n\t}{embed: embed(*f)}\n\tif err := json.Unmarshal(data, &unmarshaler); err != nil {\n\t\treturn err\n\t}\n\t*f = FulfilledAdHocExecutePromptEvent(unmarshaler.embed)\n\treturn nil\n}",
        "",
      ].join("\n"),
    });
    expect(unreadOf(model).filter((site) => site.includes("FulfilledAdHocExecutePromptEvent"))).toEqual([]);
  });
});
