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
