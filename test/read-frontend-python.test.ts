import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveCalls } from "../src/read/eval/callgraph.js";
import { sendsOf, summarize } from "../src/read/eval/summaries.js";
import type { ClassIR, Expr, FnIR, ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import { readSdk } from "../src/read/index.js";
import { judgedRequests } from "../src/read/model.js";
import { sinkRowsOf } from "../src/read/sinks/index.js";
import { PYTHON_SINKS } from "../src/read/sinks/python.js";
import { readSnippet, readSnippetModel } from "./helpers/read.js";

// Lowering of Python to ProgramFacts with the pinned tree-sitter grammar, in process. Nothing here
// runs python3: the stage report runs this file with every python binary removed from PATH.

async function lower(name: string): Promise<ProgramFacts> {
  const root = join(import.meta.dirname, "fixtures", "read", "python", name);
  const files = listSourceFiles(root, { languages: ["python"] }).files.filter((file) => file.language === "python");
  const lowered = await lowerTree("python", files);
  expect(lowered.grammarMissing).toBeUndefined();
  return lowered.facts;
}

/** The value without source positions, for comparing shapes. */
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
  if (!found) throw new Error(`no class ${id}`);
  return found;
}

function assigned(f: FnIR, target: string): Array<FnIR["assigns"][number]> {
  return f.assigns.filter((entry) => entry.target === target);
}

const lit = (v: string): Expr => ({ k: "lit", v, at: { file: "", line: 0 } });
const param = (index: number, name: string): Expr => ({ k: "param", index, name });

describe("Python frontend: resend-python (PyPI 2.51.0 excerpt)", () => {
  let facts: ProgramFacts;
  beforeAll(async () => {
    facts = await lower("resend");
  });

  it("reads the segment_id if/elif/else as one conditional with three arms of f-string templates", () => {
    const list = fn(facts, "resend/contacts/_contacts.py#Contacts.list");
    expect(list).toMatchObject({ owner: "Contacts", isStatic: true, visibility: "public" });
    expect(list.annotations.map((annotation) => annotation.name)).toEqual(["classmethod"]);
    // cls is the receiver, not a parameter: the user passes audience_id first.
    expect(list.params.map((entry) => [entry.name, entry.index, entry.type])).toEqual([
      ["audience_id", 0, "Optional[str]"],
      ["params", 1, "Optional[ListParams]"],
      ["segment_id", 2, "Optional[str]"],
    ]);
    const arms = assigned(list, "base_path");
    expect(arms.map((entry) => entry.at.line)).toEqual([27, 29, 31]);
    expect(new Set(arms.map((entry) => entry.branch)).size).toBe(1);
    expect(arms.map((entry) => entry.arm)).toEqual([0, 1, 2]);
    expect(plain(arms.map((entry) => entry.value))).toEqual(
      plain([
        { k: "fmt", style: "brace", template: lit("/segments/{}/contacts"), args: [{ value: param(2, "segment_id") }] },
        { k: "fmt", style: "brace", template: lit("/audiences/{}/contacts"), args: [{ value: param(0, "audience_id") }] },
        lit("/contacts"),
      ]),
    );
  });

  it("reads request.Request[T](path=..., verb='get') as a constructor of the package's Request class", () => {
    const list = fn(facts, "resend/contacts/_contacts.py#Contacts.list");
    const built = list.calls.map((call) => call.expr).find((expr) => expr.k === "new");
    expect(plain(built)).toEqual({
      k: "new",
      type: "Request",
      args: [
        { name: "path", value: { k: "var", name: "path" } },
        { name: "params", value: { k: "obj", entries: [], spreads: [] } },
        { name: "verb", value: { k: "lit", v: "get" } },
      ],
    });
    const perform = list.calls.map((call) => call.expr).find((expr) => expr.k === "call" && expr.callee.k === "field" && expr.callee.name === "perform_with_content");
    expect(perform && perform.k === "call" && perform.callee.k === "field" ? perform.callee.obj : undefined).toBe(built);
    expect(plain(cls(facts, "resend/request.py#Request").fields.filter((field) => field.name === "path" || field.name === "verb"))).toEqual([
      { name: "path", value: { k: "param", index: 0, name: "path" }, type: "str" },
      { name: "verb", value: { k: "param", index: 2, name: "verb" }, type: "RequestVerb" },
    ]);
  });

  it("keeps the requests.request keyword arguments and imports as written", () => {
    const request = fn(facts, "resend/http_client_requests.py#RequestsClient.request");
    const call = request.calls[0]!.expr;
    expect(call.k).toBe("call");
    if (call.k !== "call") return;
    expect(plain(call.callee)).toEqual({ k: "field", obj: { k: "var", name: "requests" }, name: "request" });
    expect(plain(call.args.slice(0, 2))).toEqual([
      { name: "method", value: param(0, "method") },
      { name: "url", value: param(1, "url") },
    ]);
    const imports = facts.imports.filter((entry) => entry.file === "resend/contacts/_contacts.py");
    expect(imports.find((entry) => entry.local === "request")).toMatchObject({ from: "resend.request", imported: "*" });
    expect(imports.find((entry) => entry.local === "Topics")).toMatchObject({ from: "._topics", imported: "Topics" });
    expect(facts.imports.find((entry) => entry.file === "resend/http_client_requests.py" && entry.local === "requests")).toMatchObject({ from: "requests", imported: "*" });
  });

  it("exports the package __init__ names", () => {
    expect(facts.entry.names).toEqual({
      Contacts: "resend/contacts/_contacts.py#Contacts",
      RequestsClient: "resend/http_client_requests.py#RequestsClient",
      Request: "resend/request.py#Request",
    });
  });
});

describe("Python frontend: stripe-python excerpt", () => {
  let facts: ProgramFacts;
  beforeAll(async () => {
    facts = await lower("stripe");
  });

  it("reads _subservices and __getattr__ as the class's lazy table", () => {
    const services = cls(facts, "stripe/_v1_services.py#V1Services");
    expect(services.lazyTable?.loader).toBe("stripe/_v1_services.py#V1Services.__getattr__");
    const table = services.lazyTable!.table;
    expect(table.k).toBe("obj");
    if (table.k !== "obj") return;
    expect(table.entries.map((entry) => entry.key)).toEqual(["accounts", "account_links", "account_sessions", "customers"]);
    expect(plain(table.entries[3]!.value)).toEqual({ k: "arr", items: [{ k: "lit", v: "stripe._customer_service" }, { k: "lit", v: "CustomerService" }] });
    expect(services.fields.map((field) => [field.name, field.type])).toEqual([
      ["accounts", "AccountService"],
      ["account_links", "AccountLinkService"],
      ["account_sessions", "AccountSessionService"],
      ["customers", "CustomerService"],
    ]);
    expect(services.bases).toEqual(["StripeService"]);
  });

  it("reads self.v1 = V1Services(...) as a constructed field of StripeClient", () => {
    const client = cls(facts, "stripe/_stripe_client.py#StripeClient");
    expect(plain(client.fields.find((field) => field.name === "v1"))).toEqual({
      name: "v1",
      value: { k: "new", type: "V1Services", args: [{ value: { k: "field", obj: { k: "var", name: "self" }, name: "_requestor" } }] },
    });
    const init = fn(facts, "stripe/_stripe_client.py#StripeClient.__init__");
    expect(init.params.map((entry) => [entry.name, entry.keyword])).toEqual([
      ["api_key", false],
      ["stripe_account", true],
      ["stripe_context", true],
    ]);
  });

  it("reads '/v1/customers/{customer}'.format(customer=...) as a brace fmt with a named argument", () => {
    const retrieve = fn(facts, "stripe/_customer_service.py#CustomerService.retrieve");
    expect(retrieve.params.map((entry) => entry.name)).toEqual(["customer", "params", "options"]);
    const request = retrieve.calls.map((call) => call.expr).find((expr) => expr.k === "call" && expr.callee.k === "field" && expr.callee.name === "_request");
    expect(plain(request && request.k === "call" ? request.args.slice(0, 2) : [])).toEqual([
      { value: { k: "lit", v: "get" } },
      {
        value: {
          k: "fmt",
          style: "brace",
          template: { k: "lit", v: "/v1/customers/{customer}" },
          args: [{ name: "customer", value: { k: "call", callee: { k: "var", name: "sanitize_id" }, args: [{ value: param(0, "customer") }] } }],
        },
      },
    ]);
  });

  it("reads the package __init__: names, and the lazy import map behind the module __getattr__", () => {
    expect(facts.entry.names).toEqual({ StripeClient: "stripe/_stripe_client.py#StripeClient" });
    expect(facts.entry.lazy).toEqual({ billing: "stripe/billing/__init__.py", V2Services: "stripe/_v2_services.py#V2Services" });
    expect(fn(facts, "stripe/__init__.py#__getattr__").visibility).toBe("public");
  });
});

describe("Python frontend: shapes (synthetic)", () => {
  let facts: ProgramFacts;
  beforeAll(async () => {
    facts = await lower("shapes");
  });

  it("reads module constants, a constant set in try and except, and class constants and fields", () => {
    expect(plain(facts.constants["pkg/client.py#BASE"])).toEqual({ k: "lit", v: "/v1" });
    expect(plain(facts.constants["pkg/client.py#VERSION_PATH"])).toEqual({ k: "concat", parts: [{ k: "var", name: "BASE" }, { k: "lit", v: "/version" }] });
    expect(plain(facts.constants["pkg/client.py#TIMEOUT"])).toEqual({ k: "cond", branches: [{ k: "num", v: 30 }, { k: "num", v: 60 }] });
    const client = cls(facts, "pkg/client.py#Client");
    expect(client).toMatchObject({ exported: true, bases: ["object"] });
    expect(plain(client.constants)).toEqual({ API_ROOT: { k: "lit", v: "/api" } });
    expect(plain(client.fields)).toEqual([
      { name: "session", type: "rq.Session" },
      // A field set from a typed constructor parameter takes the parameter type.
      { name: "token", value: param(0, "token"), type: "str" },
      { name: "widgets", value: { k: "new", type: "Widget", args: [{ value: { k: "var", name: "self" } }] } },
      {
        name: "_http",
        value: { k: "call", callee: { k: "field", obj: { k: "var", name: "httpx" }, name: "Client" }, args: [{ name: "base_url", value: param(1, "base_url") }] },
      },
    ]);
  });

  it("reads @property and @cached_property as getters, and decorators as annotations", () => {
    const client = cls(facts, "pkg/client.py#Client");
    expect(plain(client.getters)).toEqual([
      { name: "me", returns: [{ k: "new", type: "Account", args: [{ value: { k: "var", name: "self" } }] }] },
      { name: "admin", returns: [{ k: "new", type: "Admin", args: [{ value: { k: "var", name: "self" } }] }] },
    ]);
    expect(fn(facts, "pkg/client.py#Client.admin").annotations.map((annotation) => annotation.name)).toEqual(["functools.cached_property"]);
    expect(fn(facts, "pkg/client.py#Client.version")).toMatchObject({ isStatic: true, params: [], returns: [{ k: "var", name: "VERSION_PATH" }] });
  });

  it("reads positional, default, *args, keyword-only and **kwargs parameters", () => {
    expect(plain(fn(facts, "pkg/client.py#Client.paths").params)).toEqual([
      { name: "widget_id", index: 0, variadic: false, keyword: false },
      { name: "kind", index: 1, variadic: false, keyword: false },
      { name: "args", index: 2, variadic: true, keyword: false },
      { name: "page", index: 3, variadic: false, keyword: true, default: { k: "num", v: 1 } },
      { name: "size", index: 4, variadic: false, keyword: true, default: { k: "num", v: 20 }, type: "int" },
      { name: "kwargs", index: 5, variadic: true, keyword: true },
    ]);
  });

  it("reads f-strings as brace fmt, % as percent fmt, .format as brace fmt, and folds a literal .upper()", () => {
    const paths = fn(facts, "pkg/client.py#Client.paths");
    const value = (target: string): unknown => plain(assigned(paths, target)[0]!.value);
    const widget = param(0, "widget_id");
    const kind = param(1, "kind");
    expect(value("a")).toEqual(plain({ k: "fmt", style: "brace", template: lit("/widgets/{}/{!r:>3}/{{raw}}"), args: [{ value: widget }, { value: kind }] }));
    expect(value("b")).toEqual(plain({ k: "fmt", style: "percent", template: lit("/widgets/%s/parts/%d"), args: [{ value: widget }, { value: param(3, "page") }] }));
    expect(value("c")).toEqual(plain({ k: "fmt", style: "percent", template: lit("/widgets/%(id)s"), args: [{ name: "id", value: widget }] }));
    expect(value("d")).toEqual(plain({ k: "fmt", style: "brace", template: lit("/widgets/{}/{kind}"), args: [{ value: widget }, { name: "kind", value: kind }] }));
    expect(value("e")).toEqual({ k: "fmt", style: "brace", template: { k: "var", name: "TEMPLATE" }, args: [{ value: widget }] });
    expect(value("f")).toEqual({ k: "lit", v: "GET" });
    expect(value("g")).toEqual(plain({ k: "concat", parts: [lit("/a"), lit("/b"), { k: "fmt", style: "brace", template: lit("/{}"), args: [{ value: kind }] }] }));
    // Formatting is not a call; the one call is the send.
    expect(plain(paths.calls.map((call) => call.expr))).toEqual([
      { k: "call", callee: { k: "field", obj: { k: "var", name: "rq" }, name: "get" }, args: [{ value: { k: "var", name: "a" } }, { name: "params", value: param(5, "kwargs") }] },
    ]);
  });

  it("reads a loop that appends to a path as one loopJoin", () => {
    const joined = fn(facts, "pkg/client.py#Client.joined");
    expect(plain(joined.assigns.map((entry) => [entry.target, entry.value]))).toEqual([
      ["path", { k: "concat", parts: [{ k: "lit", v: "/widgets/" }, param(0, "widget_id")] }],
      ["path", { k: "loopJoin", seed: { k: "var", name: "path" }, each: { k: "var", name: "segment" }, over: param(1, "segments"), sep: "/" }],
    ]);
  });

  it("reads if/elif without else as one conditional, and or and ternaries as cond", () => {
    const chosen = fn(facts, "pkg/client.py#Client.chosen");
    const paths = assigned(chosen, "path");
    expect(paths.map((entry) => [entry.branch === undefined, entry.arm])).toEqual([
      [true, undefined],
      [false, 0],
      [false, 1],
    ]);
    expect(paths[1]!.branch).toBe(paths[2]!.branch);
    // `kind or "none"` stops at a known truthy operand; `1 if kind else 2` keeps its test.
    expect(plain(assigned(chosen, "name")[0]!.value)).toEqual({ k: "cond", branches: [param(0, "kind"), { k: "lit", v: "none" }], short: "or" });
    expect(plain(assigned(chosen, "size")[0]!.value)).toEqual({ k: "cond", branches: [{ k: "num", v: 1 }, { k: "num", v: 2 }], test: param(0, "kind") });
  });

  it("reads a caller's verb through `method or \"GET\"`, and a ternary whose test the caller fixes, as one request", async () => {
    // Synthetic. Without the operator, DELETE and GET were both alternatives and the verb was unknown.
    const facts = await readSnippetModel("python", {
      "acme/client.py": [
        "import requests",
        "",
        "class Client:",
        "    def _send(self, path, method=None, versioned=True):",
        '        base = "https://api.acme.test/v2" if versioned else "https://api.acme.test/v1"',
        '        return requests.request(method or "GET", base + path)',
        "",
        "    def list_items(self):",
        '        return self._send("/items")',
        "",
        "    def remove_item(self, item_id):",
        '        return self._send("/items/" + item_id, "DELETE")',
        "",
      ].join("\n"),
    });
    expect(facts.requests.map((fact) => `${fact.impl} ${fact.shape} ${fact.alternatives}`).sort()).toEqual(["Client.list_items GET /v2/items 1", "Client.remove_item DELETE /v2/items/{} 1"]);
    expect(facts.unread).toEqual([]);
  });

  it("reads self.post() on a class built on a library client (class ApiClient(httpx2.Client), PagerDuty) as the library's", async () => {
    // Synthetic, after python-pagerduty's ApiClient. Both spellings of the base name the library with its module.
    for (const head of ["import httpx2\n\nclass ApiClient(httpx2.Client):", "from httpx2 import Client\n\nclass ApiClient(Client):"]) {
      const facts = await readSnippetModel("python", {
        "pd/client.py": [head, "    def send_event(self, body):", '        return self.post("/v2/enqueue", json=body)', "", "    def get_incident(self, incident_id):", '        return self.get("/incidents/" + incident_id)', ""].join("\n"),
      });
      expect(facts.requests.map((fact) => `${fact.impl} ${fact.shape} ${fact.via.at(-1)?.rule}`), head).toEqual(["ApiClient.send_event POST /v2/enqueue py/httpx2.Client.post", "ApiClient.get_incident GET /incidents/{} py/httpx2.Client.get"]);
      expect(facts.unread).toEqual([]);
    }
    // A base the package defines is its own class: its name never reaches a library row.
    const own = await readSnippetModel("python", {
      "pd/client.py": ["import httpx2", "", "class Client:", "    pass", "", "class ApiClient(Client):", "    def get_incident(self, incident_id):", '        return self.get("/incidents/" + incident_id)', ""].join("\n"),
    });
    expect(own.requests.filter((fact) => fact.via.some((step) => step.rule.startsWith("py/httpx2")))).toEqual([]);
  });

  it("reads async functions, a walrus, a nested function and a lambda", () => {
    const fetch = fn(facts, "pkg/client.py#Client.fetch");
    expect(fetch.isAsync).toBe(true);
    expect(assigned(fetch, "found")).toHaveLength(1);
    const inner = fn(facts, "pkg/client.py#Client.fetch.inner");
    // A closure in a method keeps the method's class, so its self is the instance.
    expect(inner).toMatchObject({ isAsync: true, visibility: "private", owner: "Client" });
    expect(plain(inner.returns)).toEqual([{ k: "call", callee: { k: "field", obj: { k: "field", obj: { k: "var", name: "self" }, name: "_http" }, name: "get" }, args: [{ value: { k: "var", name: "url" } }] }]);
    const handler = assigned(fetch, "handler")[0]!.value;
    expect(handler.k).toBe("lambda");
    const lambda = fn(facts, handler.k === "lambda" ? handler.fn : "");
    expect(lambda.params.map((entry) => [entry.name, entry.default?.k])).toEqual([
      ["response", undefined],
      ["ok", "bool"],
    ]);
    expect(lambda.calls).toHaveLength(1);
  });

  it("reads list appends and literal subscripts as assignment targets", () => {
    const parts = fn(facts, "pkg/client.py#Client.parts");
    expect(plain(parts.assigns.map((entry) => [entry.target, entry.value, entry.append ?? false]))).toEqual([
      ["items", { k: "arr", items: [] }, false],
      ["items", { k: "arr", items: [{ k: "lit", v: "x" }] }, true],
      ["self.headers.Accept", { k: "lit", v: "application/json" }, false],
    ]);
    expect(parts.calls).toEqual([]);
  });

  it("records imports as written and the package exports, filtered by __all__", () => {
    const imports = facts.imports.filter((entry) => entry.file === "pkg/client.py").map((entry) => [entry.local, entry.from, entry.imported]);
    expect(imports).toEqual([
      ["functools", "functools", "*"],
      ["httpx", "httpx", "*"],
      ["rq", "requests", "*"],
      ["Optional", "typing", "Optional"],
      ["Widget", ".models", "Widget"],
    ]);
    expect(facts.imports.filter((entry) => entry.file === "pkg/__init__.py").map((entry) => [entry.local, entry.from, entry.imported])).toEqual([
      ["Client", ".client", "Client"],
      ["*", ".models", "*"],
      ["errors", ".errors", "*"],
      ["helper", "._internal", "helper"],
    ]);
    expect(facts.entry).toEqual({ names: { Client: "pkg/client.py#Client", helper: "pkg/_internal.py#helper" }, reexports: ["pkg/models.py"], lazy: {} });
  });
});

describe("Python sink rows", () => {
  it("are manual rows with unique ids and receivers that compile", () => {
    const ids = PYTHON_SINKS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of PYTHON_SINKS) {
      expect(row).toMatchObject({ language: "python", provenance: "manual" });
      expect(row.callee !== undefined || (row.receiver !== undefined && row.method !== undefined)).toBe(true);
      expect(row.generator !== undefined || row.requiresImport !== undefined).toBe(true);
      if (row.receiver) expect(() => new RegExp(row.receiver!)).not.toThrow();
    }
  });

  it("cover the libraries and runtimes of design 3.3, SDK runtimes first", () => {
    for (const library of ["requests", "httpx", "aiohttp", "urllib3", "urllib.request"]) expect(PYTHON_SINKS.some((row) => row.requiresImport === library), library).toBe(true);
    const byId = new Map(PYTHON_SINKS.map((row) => [row.id, row]));
    expect(byId.get("py/requests.get")).toMatchObject({ receiver: "^requests$", method: "get", verb: { const: "GET" }, url: { arg: 0 }, query: { arg: "params" } });
    expect(byId.get("py/requests.request")).toMatchObject({ verb: { arg: 0, keyword: "method" }, url: { arg: 1, keyword: "url" } });
    expect(byId.get("py/stainless.post")).toMatchObject({ receiver: "^self$", method: "_post", generator: "stainless", verb: { const: "POST" }, url: { arg: 0 } });
    expect(byId.get("py/stainless.get_api_list")).toMatchObject({ verb: { arg: "method", default: "GET" }, url: { arg: 0, keyword: "path" } });
    const firstLibrary = PYTHON_SINKS.findIndex((row) => row.generator === undefined);
    expect(PYTHON_SINKS.slice(firstLibrary).every((row) => row.generator === undefined)).toBe(true);
    expect(new RegExp(byId.get("py/requests.Session.get")!.receiver!).test("_session")).toBe(true);
    expect(new RegExp(byId.get("py/httpx.Client.get")!.receiver!).test("httpx_client")).toBe(false);
  });
});

describe("Python sink rows through the evaluator", () => {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-py-sinks-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("read an argument given by keyword as well as by position (requests.request(method=..., url=...))", async () => {
    // Synthetic: the resend-python call shape, one call by keyword and one by position.
    writeFileSync(
      join(dir, "client.py"),
      [
        "import requests",
        "",
        "def list_contacts(segment_id):",
        '    return requests.request(method="GET", url=f"/segments/{segment_id}/contacts")',
        "",
        "def create_segment(body):",
        '    return requests.request("POST", "/segments", json=body)',
        "",
      ].join("\n"),
    );
    const files = listSourceFiles(dir, { languages: ["python"] }).files.filter((file) => file.language === "python");
    const { facts } = await lowerTree("python", files);
    const graph = resolveCalls(facts, PYTHON_SINKS);
    const out = sendsOf(facts, summarize(facts, graph, PYTHON_SINKS), graph);
    expect(out.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`).sort()).toEqual(["GET /segments/{segment_id}/contacts", "POST /segments"]);
    expect(out.unread).toEqual([]);
  });
});

describe("Python sink rows: whole method names, httpx2 and the stripe runtime", () => {
  it("match a method by its whole name, so self._get_page_items() is not self._get() and request_with_retries is not request", async () => {
    // Synthetic. The call graph anchors every row's method (read-callgraph.test.ts); this reads it end to end.
    const facts = await readSnippetModel("python", {
      "acme/client.py": [
        "import requests",
        "",
        "class Client:",
        "    def __init__(self):",
        "        self.session = requests.Session()",
        "",
        "    def get_user(self, user_id):",
        "        return self.session.request(\"GET\", \"https://api.acme.test/v1/users/\" + user_id)",
        "",
        "    def retry_user(self, user_id):",
        "        return self.session.request_with_retries(\"GET\", \"https://api.acme.test/v1/retry/\" + user_id)",
        "",
      ].join("\n"),
    });
    const sends = facts.requests.filter((fact) => fact.via.some((step) => step.rule.startsWith("py/requests")));
    expect(sends.map((fact) => fact.shape)).toEqual(["GET /v1/users/{}"]);
    expect(facts.requests.some((fact) => fact.pathTemplate.startsWith("/v1/retry"))).toBe(false);
  });

  it("read httpx2 (the httpx API under its own module) and stripe's _APIRequestor only where the file imports them", () => {
    const byId = new Map(PYTHON_SINKS.map((row) => [row.id, row]));
    expect(byId.get("py/httpx2.Client.get")).toMatchObject({ requiresImport: "httpx2", verb: { const: "GET" }, url: { arg: 0, keyword: "url" } });
    expect(new RegExp(byId.get("py/httpx2.Client.get")!.receiver!).test("Client")).toBe(true);
    expect(byId.get("py/stripe._APIRequestor.request")).toMatchObject({ receiver: "^_APIRequestor$", requiresImport: "stripe._api_requestor", verb: { arg: 0, keyword: "method" }, url: { arg: 1, keyword: "url" } });
  });
});

describe("Python readers on pinned excerpts (old extractors off)", () => {
  const FIXTURES = join(import.meta.dirname, "fixtures", "read", "python");

  it("openai-python (Castiron): reads self._post and self._get_api_list, and leaves self._get_page_items alone", async () => {
    const { model } = await readSdk(join(FIXTURES, "openai"), { legacy: "off" });
    expect(model.generator?.name).toBe("castiron");
    expect(judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate}`).sort()).toEqual(["GET /files", "POST /files"]);
    expect(model.unread.filter((site) => site.site.file.endsWith("_base_client.py"))).toEqual([]);
    // The evaluator reads both on its own (the Stainless pack reads them too and its facts win the merge).
    const files = listSourceFiles(join(FIXTURES, "openai"), { languages: ["python"] }).files.filter((file) => file.language === "python");
    const { facts } = await lowerTree("python", files);
    const rows = sinkRowsOf("python", { name: "castiron", evidence: [] });
    const graph = resolveCalls(facts, rows);
    const out = sendsOf(facts, summarize(facts, graph, rows), graph);
    expect(out.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.via.at(-1)?.rule}`).sort()).toEqual(["GET /files py/stainless.get_api_list", "POST /files py/stainless.post"]);
    expect(out.unread).toEqual([]);
  });

  it("webscraping-ai-python: a field set from a typed constructor parameter (http_client: Optional[httpx.Client]) is an httpx client", async () => {
    const { model } = await readSdk(join(FIXTURES, "webscraping-ai"), { legacy: "off" });
    const client = model.requests.find((fact) => fact.impl === "Client.account");
    expect(client && `${client.verb} ${client.pathTemplate} ${client.via.map((step) => step.rule).join(" > ")}`).toBe("GET /account self-call > self-call > py/httpx.Client.get");
  });
});

describe("Python value flow end to end (readSnippet, old extractors off)", () => {
  it("reads every arm of an if/elif/else path, and % and .format templates, through requests (synthetic, the resend Contacts.list shape)", async () => {
    const facts = await readSnippet("python", {
      "contacts.py": [
        "import requests",
        "",
        "BASE = 'https://api.example.test'",
        "",
        "def list_contacts(audience_id=None, segment_id=None):",
        "    if segment_id:",
        '        path = f"/segments/{segment_id}/contacts"',
        "    elif audience_id:",
        '        path = "/audiences/%s/contacts" % audience_id',
        "    else:",
        '        path = "/contacts"',
        "    return requests.get(BASE + path)",
        "",
        "def get_contact(contact_id):",
        '    return requests.request("DELETE", BASE + "/contacts/{}".format(contact_id))',
        "",
      ].join("\n"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`).sort()).toEqual(["DELETE /contacts/{contact_id}", "GET /audiences/{audience_id}/contacts", "GET /contacts", "GET /segments/{segment_id}/contacts"]);
  });
});

describe("Python string methods on paths (readSnippet, old extractors off)", () => {
  it("path.lstrip('/') keeps the path (slackapi/python-slack-sdk@1b59fea3 web/internal_utils.py _get_url shape, MIT)", async () => {
    // OLD (165eb7c7): lstrip was no builtin, so every api_call path was unknown and 104 routes were read only by the old extractor.
    const facts = await readSnippet("python", {
      "client.py": [
        "from urllib.parse import urljoin",
        "import requests",
        "",
        "def _get_url(base_url, api_method):",
        '    api_method = api_method.lstrip("/")',
        "    return urljoin(base_url, api_method)",
        "",
        "class WebClient:",
        '    base_url = "https://slack.com/api/"',
        "",
        "    def chat_post_message(self, channel):",
        '        return requests.post(_get_url(self.base_url, "chat.postMessage"), json={"channel": channel})',
        "",
      ].join("\n"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["POST /api/chat.postMessage"]);
  });

  it("the pieces of a parameter split on '/' are still the caller's value (replicate/replicate-python@d2956ff9 deployment.py, Apache-2.0)", async () => {
    // OLD (165eb7c7): `owner, name = name.split("/", 1)` made both pieces unknown, so the path was a dynamic-path site.
    const facts = await readSnippet("python", {
      "deployments.py": [
        "import httpx",
        "",
        "class Deployments:",
        "    def __init__(self, client: httpx.Client):",
        "        self._client = client",
        "",
        "    def get(self, name):",
        '        owner, name = name.split("/", 1)',
        '        return self._client.request("GET", f"/v1/deployments/{owner}/{name}")',
        "",
      ].join("\n"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate.replace(/\{[^}]*\}/g, "{}")}`)).toEqual(["GET /v1/deployments/{}/{}"]);
  });
});

// Landing B recall stage: one case per cause that kept the Python frontend below the old extractors on a
// non-held-out clone. Each snippet is a trimmed copy of the named file; the shapes are kept, the bodies cut.
describe("Python recall causes with the old extractors off (landing B)", () => {
  const shapes = (model: Awaited<ReturnType<typeof readSnippetModel>>): string[] => judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate}`).sort();

  it("reads swagger-codegen API classes built on the ApiClient their constructor defaults to, each one an entry (Asana/python-asana@a91a7505, MIT)", async () => {
    // asana/api/users_api.py: `if api_client is None: api_client = ApiClient()` then `self.api_client = api_client`.
    const api = (name: string, verb: string, path: string): string =>
      ["from asana.api_client import ApiClient", "", `class ${name}(object):`, "    def __init__(self, api_client=None):", "        if api_client is None:", "            api_client = ApiClient()", "        self.api_client = api_client", "", "    def call(self, gid):", `        return self.api_client.call_api('${path}', '${verb}')`, ""].join("\n");
    const model = await readSnippetModel("python", {
      "asana/__init__.py": "from asana.api_client import ApiClient\nfrom asana.api.users_api import UsersApi\nfrom asana.api.tasks_api import TasksApi\n",
      "asana/api_client.py": ["from asana.rest import RESTClientObject", "", "class ApiClient(object):", "    def __init__(self):", "        self.rest_client = RESTClientObject()", "", "    def call_api(self, resource_path, method):", "        return self.request(method, 'https://app.asana.com/api/1.0' + resource_path)", "", "    def request(self, method, url):", "        return self.rest_client.request(method, url)", ""].join("\n"),
      "asana/rest.py": ["import urllib3", "", "class RESTClientObject(object):", "    def __init__(self):", "        self.pool_manager = urllib3.PoolManager()", "", "    def request(self, method, url):", "        return self.pool_manager.request(method, url)", ""].join("\n"),
      "asana/api/__init__.py": "",
      "asana/api/users_api.py": api("UsersApi", "GET", "/users/{user_gid}"),
      "asana/api/tasks_api.py": api("TasksApi", "POST", "/tasks"),
    });
    expect(shapes(model)).toEqual(["GET /api/1.0/users/{user_gid}", "POST /api/1.0/tasks"]);
    expect(model.abstain).toBeUndefined();
  });

  it("reads a field declared with a typing.Protocol as the class the constructor's callers pass (ActiveCampaign/postmark-python@2baa7682, MIT)", async () => {
    // postmark/models/bounces/manager.py: BounceManager(client: HTTPClient), built as BounceManager(self) in ServerClient.
    const facts = await readSnippet("python", {
      "postmark/utils/types.py": ["from typing import Protocol", "", "class HTTPClient(Protocol):", "    async def get(self, endpoint, params=None): ...", ""].join("\n"),
      "postmark/models/bounces/manager.py": ["from postmark.utils.types import HTTPClient", "", "class BounceManager:", "    def __init__(self, client: HTTPClient):", "        self.client = client", "", "    async def get_delivery_stats(self):", '        return await self.client.get("/deliverystats")', ""].join("\n"),
      "postmark/clients/server_client.py": ["import httpx", "from postmark.models.bounces.manager import BounceManager", "", "class ServerClient:", "    def __init__(self, token):", '        self._http_client = httpx.AsyncClient(base_url="https://api.postmarkapp.com")', "        self.bounces = BounceManager(self)", "", "    async def request(self, method, endpoint, **kwargs):", "        return await self._http_client.request(method, endpoint, **kwargs)", "", "    async def get(self, endpoint, params=None):", '        return await self.request("GET", endpoint, params=params)', ""].join("\n"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /deliverystats"]);
  });

  it("follows a transport handed by keyword through super().__init__ and a local set in two arms (ramp-public/ramp-python@21dcf421, MIT)", async () => {
    // src/ramp/client.py Ramp.__init__ and src/ramp/_generated/agent_tools.py: Ramp -> AgentTools -> AgentToolsAccounting.
    const facts = await readSnippet("python", {
      "ramp/_types.py": ["from typing import Protocol", "", "class SyncTransport(Protocol):", "    def request(self, *, method, path): ...", ""].join("\n"),
      "ramp/_http.py": ["import httpx", "", "class HttpxTransport:", "    def __init__(self, access_token=None):", "        self._client = httpx.Client()", "", "    def request(self, *, method, path):", '        return self._client.request(method, "https://api.ramp.com" + path)', ""].join("\n"),
      "ramp/_generated/agent_tools.py": [
        "from .._types import SyncTransport",
        "",
        "class AgentToolsAccounting:",
        "    def __init__(self, transport: SyncTransport) -> None:",
        "        self._transport = transport",
        "",
        "    def categories(self):",
        '        return self._transport.request(method="POST", path="/developer/v1/agent-tools/get-tracking-categories")',
        "",
        "class AgentTools:",
        "    def __init__(self, transport: SyncTransport) -> None:",
        "        self.accounting = AgentToolsAccounting(transport)",
        "",
        "class Ramp:",
        "    def __init__(self, *, transport: SyncTransport) -> None:",
        "        self.agent_tools = AgentTools(transport)",
        "",
      ].join("\n"),
      "ramp/client.py": [
        "from ._generated.agent_tools import Ramp as _GeneratedRamp",
        "from ._http import HttpxTransport",
        "",
        "class Ramp(_GeneratedRamp):",
        "    def __init__(self, *, access_token=None, transport=None) -> None:",
        "        if transport is not None:",
        "            resolved_transport = transport",
        "        else:",
        "            resolved_transport = HttpxTransport(access_token=access_token)",
        "        super().__init__(transport=resolved_transport)",
        "",
      ].join("\n"),
      "ramp/__init__.py": "from .client import Ramp\n",
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["POST /developer/v1/agent-tools/get-tracking-categories"]);
  });

  it("reads `.format(**mapping)` placeholders the mapping fills at run time as holes (stytchauth/stytch-python@4e1bf1bc, MIT)", async () => {
    // stytch/core/api_base.py url_for: urljoin(base, route) then url.format(**{k: quote(v) for k, v in data.items()}).
    const facts = await readSnippet("python", {
      "stytch/api.py": [
        "import requests",
        "",
        "def url_for(route, data):",
        '    url = "https://test.stytch.com" + route',
        "    encoded = {key: str(value) for key, value in data.items()}",
        "    return url.format(**encoded)",
        "",
        "def get_member(organization_id, member_id):",
        '    url = url_for("/v1/b2b/organizations/{organization_id}/members/{member_id}", {"organization_id": organization_id, "member_id": member_id})',
        "    return requests.get(url)",
        "",
      ].join("\n"),
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /v1/b2b/organizations/{organization_id}/members/{member_id}"]);
  });

  it("reads mixin API classes through the executor their subclass builds from a mapping default and a local class (okta/okta-sdk-python@380294d2, Apache-2.0)", async () => {
    // okta/client.py: class Client(AgentPoolsApi, ...) sets self._request_executor = user_config.get("requestExecutor", RequestExecutor)(...);
    // okta/request_executor.py: impl = http_client or HTTPClient; self._http_client = impl(...).
    const facts = await readSnippet("python", {
      "okta/http_client.py": ["import aiohttp", "", "class HTTPClient:", "    def __init__(self, config):", "        self._session = aiohttp.ClientSession()", "", "    async def send_request(self, request):", '        return await self._session.request(request["method"], request["url"])', ""].join("\n"),
      "okta/request_executor.py": [
        "from okta.http_client import HTTPClient",
        "",
        "class RequestExecutor:",
        "    def __init__(self, config, cache, http_client=None):",
        "        http_client_impl = http_client or HTTPClient",
        "        self._http_client = http_client_impl({})",
        "",
        "    async def create_request(self, method, url):",
        '        return {"method": method, "url": "https://example.okta.com" + url}',
        "",
        "    async def execute(self, request):",
        "        return await self._http_client.send_request(request)",
        "",
      ].join("\n"),
      "okta/api/agent_pools_api.py": [
        "class AgentPoolsApi:",
        "    async def activate_agent_pools_update(self, pool_id):",
        '        request = await self._request_executor.create_request("POST", "/api/v1/agentPools/{poolId}/activate".format(poolId=pool_id))',
        "        return await self._request_executor.execute(request)",
        "",
      ].join("\n"),
      "okta/client.py": [
        "from okta.api.agent_pools_api import AgentPoolsApi",
        "from okta.request_executor import RequestExecutor",
        "",
        "class Client(AgentPoolsApi):",
        "    def __init__(self, user_config={}):",
        '        self._request_executor = user_config.get("requestExecutor", RequestExecutor)({}, None, user_config.get("httpClient", None))',
        "",
      ].join("\n"),
      "okta/__init__.py": "from okta.client import Client\n",
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["POST /api/v1/agentPools/{pool_id}/activate"]);
  });
});
