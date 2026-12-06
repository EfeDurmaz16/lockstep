import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { programIndex } from "../src/read/eval/program.js";
import { readSdk } from "../src/read/index.js";
import { judgedRequests, type SdkModel } from "../src/read/model.js";
import { fn, program } from "./fixtures/read/eval/build.js";
import { readSnippetModel, withFixtureCopy } from "./helpers/read.js";

// The client graph on Python: from the client class the package exports, through constructed fields,
// typed field declarations and string-keyed service tables read by __getattr__, to the request facts.
// The old extractors are off, so nothing here runs python3.

const FIXTURES = join(import.meta.dirname, "fixtures", "read", "python");

/** Each public call path with the requests it reaches, as "VERB /path". */
function reach(model: SdkModel): Record<string, string[]> {
  const byId = new Map(judgedRequests(model).map((fact) => [fact.id, `${fact.verb} ${fact.pathTemplate}`]));
  const out: Record<string, string[]> = {};
  for (const method of model.methods) out[method.callPath] = method.requests.map((id) => byId.get(id) ?? `? ${id}`);
  return out;
}

describe("client graph: stripe-python StripeClient (17.0.0 excerpt)", () => {
  it("enters at the client class the package is named after, not a transport class exported before it", async () => {
    const { model } = await readSdk(join(FIXTURES, "stripe-client"), { legacy: "off" });
    expect(model.entry).toMatchObject({ kind: "class", exportName: "StripeClient", keywords: { token: "api_key" } });
  });

  it("reaches services through _subservices and __getattr__, and the request through _APIRequestor.request", async () => {
    const { model } = await readSdk(join(FIXTURES, "stripe-client"), { legacy: "off" });
    const paths = reach(model);
    expect(paths["v1.customers.retrieve"]).toEqual(["GET /v1/customers/{customer}"]);
    expect(paths["v1.treasury.inbound_transfers.cancel"]).toEqual(["POST /v1/treasury/inbound_transfers/{inbound_transfer}/cancel"]);
    const retrieve = judgedRequests(model).find((fact) => fact.impl === "CustomerService.retrieve");
    expect(retrieve?.via.map((step) => step.rule)).toEqual(["self-call", "py/stripe._APIRequestor.request"]);
    expect(retrieve?.provenance).toMatchObject({ verb: "summary", path: "summary" });
  });

  it("keeps two service classes of one name apart by their whole module name (treasury and test_helpers.treasury)", async () => {
    const { model } = await readSdk(join(FIXTURES, "stripe-client"), { legacy: "off" });
    expect(Object.keys(reach(model)).filter((path) => path.startsWith("v1.treasury."))).toEqual(["v1.treasury.inbound_transfers.cancel"]);
    // The program index resolves a dotted module by its whole name; its last two segments decide only when that finds nothing.
    const at = (file: string) => fn(file, "<module>");
    const index = programIndex(program("python", { fns: [at("stripe/treasury/_inbound_transfer_service.py"), at("stripe/test_helpers/treasury/_inbound_transfer_service.py"), at("stripe/_treasury_service.py"), at("src/acme/http/client.py")] }));
    expect(index.moduleFiles("stripe/_treasury_service.py", "stripe.treasury._inbound_transfer_service")).toEqual(["stripe/treasury/_inbound_transfer_service.py"]);
    expect(index.moduleFiles("stripe/_treasury_service.py", "stripe.test_helpers.treasury._inbound_transfer_service")).toEqual(["stripe/test_helpers/treasury/_inbound_transfer_service.py"]);
    expect(index.moduleFiles("stripe/_treasury_service.py", "acme.http.client")).toEqual(["src/acme/http/client.py"]);
    expect(index.moduleFiles("stripe/_treasury_service.py", "requests")).toEqual([]);
  });

  it("does not count a __getattr__ whose service table was read as dynamic dispatch: the abstain names the calls left unread", async () => {
    // The fixture plus a synthetic event class that sends through an untyped client four times (stripe's event notifications).
    const model = await withFixtureCopy(join(FIXTURES, "stripe-client"), async (copy) => {
      const methods = ["a", "b", "c", "d"].map((name) => `    def fetch_${name}(self):\n        return self._client.raw_request("get", "/v2/core/events/${name}")\n`);
      mkdirSync(join(copy, "stripe", "events"));
      writeFileSync(join(copy, "stripe", "events", "_event_notification.py"), ["class EventNotification:", "    def __init__(self, client):", "        self._client = client", "", ...methods].join("\n"));
      return (await readSdk(copy, { legacy: "off" })).model;
    });
    expect(model.graphShare).toBeLessThan(0.8);
    expect(model.abstain?.code).toBe("call-style-unread");
    expect(model.abstain?.detail).toMatch(/self\._client\.raw_request \(4\)$/);
  });
});

// Resend's shape (resend-node): every resource keeps the client in a constructor parameter property, and the
// client holds an alias (this.audiences = this.segments). The alias walk once followed audiences.resend back
// into the client and re-expanded it under every prefix, so resend-node listed 50,000 call paths
// (audiences.resend.contacts.resend.segments...) and `read --json` printed 79 MB.
describe("client graph: a resource that holds its client", () => {
  const RESEND_SHAPE = {
    "package.json": '{ "name": "resend-shape", "version": "1.0.0", "main": "index.ts" }\n',
    "index.ts": [
      "class Segments {",
      "  constructor(private readonly resend: Resend) {}",
      "  create(name: string) { return this.resend.post(\"/segments\", { name }); }",
      "}",
      "class Contacts {",
      "  constructor(private readonly resend: Resend) {}",
      "  create(email: string) { return this.resend.post(\"/contacts\", { email }); }",
      "}",
      "export class Resend {",
      "  readonly segments = new Segments(this);",
      "  readonly audiences = this.segments;",
      "  readonly contacts = new Contacts(this);",
      "  constructor(readonly key: string) {}",
      "  async post(path: string, body: unknown) { return fetch(`https://api.resend.test${path}`, { method: \"POST\", body: JSON.stringify(body) }); }",
      "}",
      "",
    ].join("\n"),
  };

  it("a parameter declared name?: T is optional (resend-node batch.send(payload, requestOptions?: Options))", async () => {
    const model = await readSnippetModel("ts", {
      ...RESEND_SHAPE,
      "index.ts": RESEND_SHAPE["index.ts"].replace("create(email: string) {", "create(email: string, options?: { idempotencyKey: string }) {"),
    });
    expect(model.methods.find((method) => method.callPath === "contacts.create")?.params.map((param) => [param.name, param.optional])).toEqual([["email", false], ["options", true]]);
  });

  it("walks an alias once and never back into a class already on the path", async () => {
    const model = await readSnippetModel("ts", RESEND_SHAPE);
    expect(model.methods.map((method) => method.callPath).sort()).toEqual(["audiences.create", "contacts.create", "post", "segments.create"]);
    expect(model.methods.find((method) => method.callPath === "audiences.create")?.aliasOf).toBe("segments.create");
    expect(reach(model)["audiences.create"]).toEqual(["POST /segments"]);
  });
});
