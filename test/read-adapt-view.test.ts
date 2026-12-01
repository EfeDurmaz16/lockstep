// The adapt view (src/read/legacy/adapt-view.ts): the reader's SdkModel as the SdkSurface adapt maps. Each
// case reads source with the old extractors off, so the routes, bindings and entry come from the client
// graph and the evaluator only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mapSurface } from "../src/adapt/map.js";
import { coverageOf } from "../src/adapt/report.js";
import type { SdkMethod } from "../src/adapt/types.js";
import { readSdk } from "../src/read/index.js";
import { toSdkSurface } from "../src/read/legacy/adapt-view.js";
import { parseOpenApi } from "./helpers/compat.js";
import { readSnippetModel, withFixtureCopy } from "./helpers/read.js";

const TARGET = { ecosystem: "local" as const, package: "fixture", root: "/fixture", importPath: "/fixture/index.js" };

function method(methods: readonly SdkMethod[], path: string): SdkMethod {
  const found = methods.find((entry) => entry.path === path);
  if (!found) throw new Error(`no method ${path} in ${methods.map((entry) => entry.path).join(", ")}`);
  return found;
}

// A small resource SDK: a transport that takes its verb and path from the caller, a resource class, a
// helper whose verb is its caller's, and an alias property (this.people = this.contacts, Resend's shape).
const TS_SDK = {
  "package.json": '{ "name": "contacts-sdk", "version": "1.0.0", "main": "index.js" }\n',
  "index.js": [
    "class Http {",
    "  constructor(options) { this.options = options; }",
    "  async request(method, path, body) {",
    "    const response = await fetch(this.options.baseUrl + path, { method, body: body ? JSON.stringify(body) : undefined });",
    "    return response.json();",
    "  }",
    "}",
    "class Contacts {",
    "  constructor(http) { this.http = http; }",
    "  update(options) { return this.http.request(\"PATCH\", `/contacts/${options.id}`, { first_name: options.firstName, last_name: options.lastName }); }",
    "  call(verb, id) { return this.http.request(verb, `/contacts/${id}`); }",
    "  get(id) { return this.call(\"GET\", id); }",
    "  create(payload) { return this.http.request(\"POST\", \"/contacts\", payload); }",
    "}",
    "class Client {",
    "  constructor(token, options = {}) {",
    "    this.http = new Http({ token, baseUrl: options.baseUrl });",
    "    this.contacts = new Contacts(this.http);",
    "    this.people = this.contacts;",
    "  }",
    "}",
    "module.exports = { Client };",
    "",
  ].join("\n"),
};

describe("toSdkSurface on a TypeScript client", () => {
  it("builds the class entry from the constructor and lists the resource methods by call path", async () => {
    const surface = toSdkSurface(await readSnippetModel(["ts", "js"], TS_SDK), TARGET);
    expect(surface.language).toBe("ts");
    expect(surface.entry).toEqual({ kind: "class", exportName: "Client", args: [{ kind: "token" }, { kind: "options", keys: { baseUrl: "baseUrl" } }] });
    // The transport (http.request forwards its caller's verb and path) and the helper whose verb is its
    // caller's (contacts.call) are not endpoint methods; the alias walks the same methods under its own name.
    expect(surface.methods.map((entry) => entry.path).sort()).toEqual(["contacts.create", "contacts.get", "contacts.update", "people.create", "people.get", "people.update"]);
    expect(method(surface.methods, "people.update").aliasOf).toBe("contacts.update");
    expect(method(surface.methods, "contacts.update").aliasOf).toBeUndefined();
  });

  it("binds holes, body keys and their renames to the method's own parameters", async () => {
    const surface = toSdkSurface(await readSnippetModel(["ts", "js"], TS_SDK), TARGET);
    expect(method(surface.methods, "contacts.update").routes).toEqual([
      {
        verb: "PATCH",
        path: "/contacts/{id}",
        shape: "PATCH /contacts/{}",
        file: "index.js",
        line: 4,
        binding: { holes: [{ param: 0, path: ["id"] }], body: { kind: "fields", ref: { param: 0, path: [] }, fields: [{ wire: "first_name", from: "firstName" }, { wire: "last_name", from: "lastName" }], rest: false } },
        via: [],
      },
    ]);
    // get(id) reaches the request through call("GET", id): the verb is read, the hole is get's own parameter.
    expect(method(surface.methods, "contacts.get").routes.map((route) => [`${route.verb} ${route.path}`, route.binding])).toEqual([["GET /contacts/{id}", { holes: [{ param: 0, path: [] }] }]]);
    expect(method(surface.methods, "contacts.create").routes[0]!.binding.body).toEqual({ kind: "param", ref: { param: 0, path: [] } });
  });

  it("maps operations by the routes the view carries, and an alias never wins over the original", async () => {
    const surface = toSdkSurface(await readSnippetModel(["ts", "js"], TS_SDK), TARGET);
    const spec = join(import.meta.dirname, "fixtures", "adapt-view", "contacts.yaml");
    const rows = mapSurface(parseOpenApi(spec, readFileSync(spec, "utf8")), surface);
    const row = (id: string) => rows.find((entry) => entry.operationId === id)!;
    expect(row("getContact")).toMatchObject({ target: "contacts.get", evidence: "route", confidence: "high", alternatives: ["people.get"] });
    expect(row("updateContact")).toMatchObject({ target: "contacts.update", evidence: "route", confidence: "high" });
    // The SDK's own spelling of the body keys reaches the adapter's call plan.
    expect(row("updateContact").call?.args).toEqual([{ kind: "object", fromPath: { id: "id" }, merge: "body", renames: { first_name: "firstName", last_name: "lastName" } }]);
    expect(row("createContact").call?.args).toEqual([{ kind: "body", renames: {} }]);
  });

  it("leaves a method the package's declarations do not name out, and says so", async () => {
    const surface = toSdkSurface(await readSnippetModel(["ts", "js"], TS_SDK), { ...TARGET, declared: ["contacts.update", "contacts.get"] });
    expect(surface.methods.map((entry) => entry.path).sort()).toEqual(["contacts.get", "contacts.update", "people.get", "people.update"]);
    expect(surface.notes).toEqual(["2 bundled method(s) are not in the package's type declarations and were left out."]);
  });
});

// A flat Python client sending through requests: keyword-named parameters, a body of whole parameters.
const PY_SDK = {
  "notes/__init__.py": "from .client import NotesClient\n",
  "notes/client.py": [
    "import requests",
    "",
    "",
    "class NotesClient:",
    "    def __init__(self, api_key, base_url=\"https://api.notes.test\"):",
    "        self.api_key = api_key",
    "        self.base_url = base_url",
    "",
    "    def get_note(self, note_id):",
    "        return requests.get(f\"{self.base_url}/notes/{note_id}\").json()",
    "",
    "    def create_note(self, title, body=None):",
    "        return requests.post(f\"{self.base_url}/notes\", json={\"title\": title, \"body\": body}).json()",
    "",
  ].join("\n"),
};

describe("toSdkSurface on a Python client", () => {
  it("reads the __init__ constructor with its keyword names and each method's routes", async () => {
    const surface = toSdkSurface(await readSnippetModel("python", PY_SDK), { ...TARGET, importPath: "notes", pythonPath: "/fixture" });
    expect(surface.language).toBe("py");
    expect(surface.entry).toEqual({ kind: "class", exportName: "NotesClient", args: [{ kind: "token" }, { kind: "baseUrl" }], keywords: { token: "api_key", baseUrl: "base_url" } });
    expect(method(surface.methods, "get_note").routes.map((route) => [`${route.verb} ${route.path}`, route.binding])).toEqual([["GET /notes/{note_id}", { holes: [{ param: 0, path: [] }] }]]);
    expect(method(surface.methods, "create_note").routes[0]!.binding.body).toEqual({ kind: "params", fields: [{ wire: "title", param: 0 }, { wire: "body", param: 1 }] });
    expect(method(surface.methods, "create_note").params).toEqual([{ name: "title", optional: false }, { name: "body", optional: true }]);
  });
});

// stripe on PyPI: the client graph roots the surface at StripeClient and every method of that sub-graph
// reads, while the package around it sends requests nobody read. The surface maps what it reads; the
// package is not judged, so nothing is called missing.
describe("a surface rooted at a sub-client (stripe-python shape)", () => {
  it("maps the sub-client's routes and is not judged, so the operation it does not send is not confirmed absent, never missing", async () => {
    const read = await withFixtureCopy(join(import.meta.dirname, "fixtures", "read", "python", "stripe-client"), async (copy) => {
      const methods = ["a", "b", "c", "d"].map((name) => `    def fetch_${name}(self):\n        return self._client.raw_request("get", "/v2/core/events/${name}")\n`);
      mkdirSync(join(copy, "stripe", "events"));
      writeFileSync(join(copy, "stripe", "events", "_event_notification.py"), ["class EventNotification:", "    def __init__(self, client):", "        self._client = client", "", ...methods].join("\n"));
      return readSdk(copy, { legacy: "off" });
    });
    expect(read.model.abstain?.code).toBe("call-style-unread");
    const surface = toSdkSurface(read.model, { ...TARGET, importPath: "stripe", pythonPath: "/fixture" });
    expect(surface.entry).toMatchObject({ kind: "class", exportName: "StripeClient", keywords: { token: "api_key" } });
    const spec = join(import.meta.dirname, "fixtures", "adapt-view", "customers.yaml");
    const ir = parseOpenApi(spec, readFileSync(spec, "utf8"));
    const rows = mapSurface(ir, surface);
    expect(rows.filter((row) => row.evidence === "route").map((row) => `${row.method} ${row.path} ${row.target}`).sort()).toEqual([
      "GET /v1/customers/{customer} v1.customers.retrieve",
      "POST /v1/treasury/inbound_transfers/{inbound_transfer}/cancel v1.treasury.inbound_transfers.cancel",
    ]);
    const coverage = coverageOf(ir, surface, rows, { read });
    expect(coverage.judgment).toMatchObject({ judged: false, code: "call-style-unread" });
    expect(coverage.missing).toEqual([]);
    expect(coverage.unproven.map((row) => row.operationId)).toEqual(["deleteCustomer"]);
  });
});
