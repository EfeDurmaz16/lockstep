import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_ALTS, MAX_DEPTH, evaluate, toStr, type EvalEnv, type Value } from "../src/read/eval/values.js";
import type { Expr } from "../src/read/facts.js";
import { readSdk } from "../src/read/index.js";
import { hasNameGuess, judgedRequests, requestId, type RequestFact, type SdkModel } from "../src/read/model.js";
import { TS_SINKS } from "../src/read/sinks/ts.js";
import { arr, classWith, concat, cond, fmt, fn, imp, lambda, loopJoin, named, nul, obj, on, param, program, readFacts, ret } from "./fixtures/read/eval/build.js";
import { safePattern } from "../src/read/eval/values.js";
import { readSnippet, readSnippetModel, withFixtureCopy } from "./helpers/read.js";
import {
  GO_TEST_SINKS,
  baseUrlField,
  branchAlternatives,
  classConstantFormat,
  defaultVerb,
  enumVerb,
  helperInAnotherModule,
  optionsCallbackVerb,
  receiverNeverUnique,
  recursion,
  variadicPathHelper,
  wrapperPrefix,
} from "./fixtures/read/eval/idioms.js";

/** Every fact any test in this file produced, for the closing name-guess check. */
const seen: RequestFact[] = [];

function read(facts: Parameters<typeof readFacts>[0], sinks?: Parameters<typeof readFacts>[1]) {
  const result = readFacts(facts, sinks);
  seen.push(...result.out.requests);
  return result;
}

function shapes(requests: readonly RequestFact[]): string[] {
  return requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`).sort();
}

function factFor(requests: readonly RequestFact[], verb: string, path: string): RequestFact {
  const found = requests.find((fact) => fact.verb === verb && fact.pathTemplate === path);
  if (!found) throw new Error(`no fact ${verb} ${path} in ${shapes(requests).join(", ")}`);
  return found;
}

/** An environment for evaluating one expression inside a bare function of a file. */
function envFor(file = "src/x.ts", depth = 0): EvalEnv {
  const facts = program("ts", { fns: [fn(file, "f")] });
  return { fn: facts.fns[0]!, facts, summaries: new Map(), bindings: new Map(), depth };
}

function texts(value: Value): string[] {
  return toStr(value)
    .alts.map((alt) => alt.map((part) => ("lit" in part ? part.lit : "hole" in part ? `{${part.hole}}` : `?${part.unknown}`)).join(""))
    .sort();
}

describe("value flow idioms", () => {
  it("reads an enum member as the verb through two wrappers down to axios (postmark.js)", () => {
    const { out } = read(enumVerb());
    expect(shapes(out.requests)).toEqual(["GET /bounces", "PUT /bounces/{id}/activate"]);
    const bounces = factFor(out.requests, "GET", "/bounces");
    expect(bounces.impl).toBe("ServerClient.getBounces");
    expect(bounces.provenance.verb).toBe("summary");
    expect(bounces.via.map((step) => step.rule)).toEqual(["self-call", "self-call", "field-ctor", "ts/axios.request"]);
    expect(bounces.site).toEqual({ file: "src/client/HttpClient.ts", line: 10 });
    expect(bounces.binding?.query).toEqual({ index: 0, name: "filter" });
    const activate = factFor(out.requests, "PUT", "/bounces/{id}/activate");
    expect(activate.binding?.holes).toEqual([{ index: 0, name: "id" }]);
    expect(activate.segments).toEqual([{ lit: "bounces" }, { hole: "id", param: { index: 0, name: "id" } }, { lit: "activate" }]);
  });

  it("reads the verb from an options object a lambda returns (openai getAPIList with method: 'post')", () => {
    const { out } = read(optionsCallbackVerb());
    expect(shapes(out.requests)).toEqual(["GET /vector_stores", "POST /vector_stores/{storeId}/search"]);
    const search = factFor(out.requests, "POST", "/vector_stores/{storeId}/search");
    expect(search.provenance.verb).toBe("literal");
    expect(search.via.at(-1)?.rule).toBe("ts/stainless.getAPIList");
    expect(search.binding?.body).toEqual({ index: 1, name: "body" });
    // No verb in the options: the row's declared default, a reviewed name source, never a name guess.
    const list = factFor(out.requests, "GET", "/vector_stores");
    expect(list.provenance.verb).toBe("constant");
    // The options helper builds data; it is not flagged as an unread transport.
    expect(out.unread).toEqual([]);
  });

  it("follows a helper in another module through an import", () => {
    const { out, graph } = read(helperInAnotherModule());
    expect(shapes(out.requests)).toEqual(["POST /v1/embeddings"]);
    const fact = out.requests[0]!;
    expect(fact.impl).toBe("Embeddings.create");
    expect(fact.via.map((step) => step.rule)).toEqual(["import", "ts/fetch"]);
    expect(fact.provenance.path).toBe("summary");
    expect(graph.calls.find((call) => call.caller.endsWith("Embeddings.create"))?.rule).toBe("import");
    // postJson itself is public but its path is the caller's: a pass-through, no fact of its own.
    expect(out.passThrough).toEqual([{ file: "src/core/http.ts", line: 4 }]);
  });

  it("adds the prefix a private wrapper puts in front of the path", () => {
    const { out } = read(wrapperPrefix());
    expect(shapes(out.requests)).toEqual(["DELETE /api/v2/cards/{cardId}", "GET /api/v2/cards"]);
    expect(out.requests.every((fact) => fact.impl !== "Api.send")).toBe(true);
  });

  it("reads a base URL from a field: the literal default wins, an option-only base leaves the prefix unknown", () => {
    const withDefault = read(baseUrlField(true)).out.requests;
    expect(shapes(withDefault)).toEqual(["GET /v1/customers/{id}"]);
    expect(withDefault[0]!.prefixUnknown).toBe(false);
    const optionOnly = read(baseUrlField(false)).out.requests;
    expect(shapes(optionOnly)).toEqual(["GET /customers/{id}"]);
    expect(optionOnly[0]!.prefixUnknown).toBe(true);
  });

  it("joins a variadic path helper's literal elements at each call site (resend-go inboxPath)", () => {
    const { out } = read(variadicPathHelper(), GO_TEST_SINKS);
    expect(shapes(out.requests)).toEqual(["GET /inboxes/{inboxId}", "GET /inboxes/{inboxId}/drafts", "GET /inboxes/{inboxId}/drafts/{draftId}"]);
    const draft = factFor(out.requests, "GET", "/inboxes/{inboxId}/drafts/{draftId}");
    expect(draft.binding?.holes).toEqual([
      { index: 1, name: "inboxId" },
      { index: 2, name: "draftId" },
    ]);
    expect(draft.via.map((step) => step.rule)).toEqual(["field-declared-type", "go/test.NewRequestWithContext"]);
    expect(draft.language).toBe("go");
  });

  it("reads a class constant inside a printf format", () => {
    const { out } = read(classConstantFormat());
    expect(shapes(out.requests)).toEqual(["GET /v1/accounts/{id}"]);
    expect(out.requests[0]!.provenance.path).toBe("constant");
  });

  it("takes a default verb from the callee's own signature (verb ?? HttpMethod.Get, method = 'GET')", () => {
    const { out } = read(defaultVerb());
    expect(shapes(out.requests)).toEqual(["DELETE /servers/{id}", "GET /servers", "GET /servers/{id}", "POST /servers"]);
    expect(factFor(out.requests, "DELETE", "/servers/{id}").impl).toBe("Servers.remove");
    expect(factFor(out.requests, "GET", "/servers/{id}").impl).toBe("Servers.get");
  });

  it("gives one fact per if/elif alternative, each counting both (resend-python segment_id)", () => {
    const { out } = read(branchAlternatives());
    expect(shapes(out.requests)).toEqual(["GET /audiences/{audience_id}/contacts", "GET /segments/{segment_id}/contacts"]);
    expect(out.requests.every((fact) => fact.alternatives === 2)).toBe(true);
    expect(out.requests.every((fact) => fact.provenance.path === "local")).toBe(true);
  });

  it("ends recursion at the fixpoint cap with an unread site of reason budget", () => {
    const { out, summaries } = read(recursion());
    const summary = summaries.get("src/walk.ts#walk")!;
    expect(summary.complete).toBe(false);
    expect(summary.unread.map((site) => site.reason)).toContain("budget");
    expect(out.unread.some((site) => site.reason === "budget" && site.impl === "walk")).toBe(true);
  });

  it("never binds a call with a receiver by a unique name (postmark-gem options.delete)", () => {
    const { out, graph } = read(receiverNeverUnique());
    expect(graph.calls.filter((call) => call.caller.endsWith("#configure"))).toEqual([]);
    expect(graph.unresolved).toEqual([]);
    expect(shapes(out.requests)).toEqual([]);
    // HttpClient.delete is public and forwards its caller's path: a pass-through, not DELETE /inbound.
    expect(out.passThrough).toEqual([{ file: "lib/postmark/http_client.rb", line: 5 }]);
  });

  it("writes fact ids, shapes and regions by the model's rules", () => {
    const { out } = read(wrapperPrefix());
    for (const fact of out.requests) {
      expect(fact.id).toBe(requestId(fact));
      expect(fact.shape).toBe(`${fact.verb} ${fact.pathTemplate.replace(/\{[^}]*\}/g, "{}")}`);
      expect(fact.region).toBe("api");
      expect(fact.via.length).toBeGreaterThan(0);
    }
  });
});

describe("evaluate", () => {
  const x = on("src/x.ts");

  it("gives one alternative for a literal and the cross product for a concat of branches", () => {
    const value = evaluate(concat(cond(x.lit("/a"), x.lit("/b")), cond(x.lit("/c"), x.lit("/d"))), envFor());
    expect(texts(value)).toEqual(["/a/c", "/a/d", "/b/c", "/b/d"]);
    expect(value.t === "str" && value.v.open).toBe(false);
  });

  it("cuts the cross product at MAX_ALTS and marks the value open", () => {
    const five = (prefix: string) => cond(...[1, 2, 3, 4, 5].map((n) => x.lit(`/${prefix}${n}`)));
    const value = evaluate(concat(five("a"), five("b")), envFor());
    expect(value.t).toBe("str");
    if (value.t !== "str") return;
    expect(value.v.alts).toHaveLength(MAX_ALTS);
    expect(value.v.open).toBe(true);
  });

  it("names printf, brace, percent and template placeholders after the parameter or field that fills them", () => {
    const env = envFor();
    expect(texts(evaluate(fmt("printf", x.lit("/v1/%s/items/%d"), param(0, "accountId"), x.f(param(1, "opts"), "itemId")), env))).toEqual(["/v1/{accountId}/items/{itemId}"]);
    expect(texts(evaluate(fmt("brace", x.lit("/users/{}/keys/{0}"), param(0, "user")), env))).toEqual(["/users/{user}/keys/{user}"]);
    expect(texts(evaluate(fmt("percent", x.lit("/teams/%(team)s/members"), named("team", param(0, "team"))), env))).toEqual(["/teams/{team}/members"]);
    expect(texts(evaluate(fmt("template", x.lit("/orgs/{org}/repos{?page}"), named("org", param(0, "org"))), env))).toEqual(["/orgs/{org}/repos"]);
    // An argument the evaluator cannot read is an unknown part, never a guess.
    expect(texts(evaluate(fmt("printf", x.lit("/x/%s"), x.call(x.v("compute"), [], 2)), env))).toEqual(["/x/?call compute"]);
  });

  it("folds pure string builtins", () => {
    const env = envFor();
    expect(texts(evaluate(x.call(x.path("strings.ToUpper"), [x.lit("Get")], 2), env))).toEqual(["GET"]);
    expect(texts(evaluate(x.call(x.f(x.lit("post"), "toUpperCase"), [], 2), env))).toEqual(["POST"]);
    expect(texts(evaluate(x.call(x.v("encodeURIComponent"), [param(0, "id")], 2), env))).toEqual(["{id}"]);
    expect(texts(evaluate(x.call(x.path("path.join"), [x.lit("/v1/"), x.lit("/files"), param(0, "id")], 2), env))).toEqual(["/v1/files/{id}"]);
    expect(texts(evaluate(x.call(x.f(arr(x.lit("users"), param(0, "id")), "join"), [x.lit("/")], 2), env))).toEqual(["users/{id}"]);
    expect(texts(evaluate(x.call(x.f(x.lit("/"), "join"), [arr(x.lit("a"), x.lit("b"))], 2), env))).toEqual(["a/b"]);
    expect(texts(evaluate(x.call(x.f(x.lit("/pet/{petId}"), "replace"), [x.lit("{petId}"), param(0, "petId")], 2), env))).toEqual(["/pet/{petId}"]);
    expect(texts(evaluate(x.call(x.f(x.lit("  /trim  "), "trim"), [], 2), env))).toEqual(["/trim"]);
    expect(texts(evaluate(x.call(x.v("sprintf"), [x.lit("/a/%s"), param(0, "id")], 2), env))).toEqual(["/a/{id}"]);
    expect(texts(evaluate(x.call(x.f(x.lit("/b/{}"), "format"), [param(0, "id")], 2), env))).toEqual(["/b/{id}"]);
    // openapi-generator Go: strings.Replace(localVarPath, "{"+"identifier"+"}", fmt.Sprintf("%v", identifier), -1).
    const filled = x.call(x.path("fmt.Sprintf"), [x.lit("%v"), param(0, "identifier")], 2);
    expect(texts(evaluate(x.call(x.path("strings.Replace"), [x.lit("/contacts/{id}"), x.lit("{id}"), filled, x.lit("-1")], 2), env))).toEqual(["/contacts/{identifier}"]);
    expect(texts(evaluate(x.call(x.path("strings.ReplaceAll"), [x.lit("/a/{x}/b/{x}"), x.lit("{x}"), param(1, "key")], 2), env))).toEqual(["/a/{key}/b/{key}"]);
  });

  it("joins a loop over a literal list, and leaves one hole for a list it cannot see", () => {
    const env = envFor();
    const literal = evaluate(loopJoin(x.lit("/root"), x.v("s"), arr(x.lit("a"), x.lit("b")), "/"), env);
    expect(texts(literal)).toEqual(["/root/a/b"]);
    const unknown = evaluate(loopJoin(x.lit("/root"), x.v("s"), param(0, "segments"), "/"), env);
    expect(texts(unknown)).toEqual(["/root/{segments}"]);
    expect(unknown.t === "str" && unknown.v.open).toBe(true);
  });

  it("is unknown with reason budget above MAX_DEPTH", () => {
    expect(evaluate(x.lit("/x"), envFor("src/x.ts", MAX_DEPTH + 1))).toEqual({ t: "unknown", why: "budget" });
  });

  it("marks a local as local and a literal as literal", () => {
    const facts = program("ts", {
      fns: [fn("src/l.ts", "send", { params: ["id"], body: [{ assign: "url", value: concat(on("src/l.ts").lit("/items/", 2), param(0, "id")), line: 2 }, { call: on("src/l.ts").call(on("src/l.ts").v("fetch", 3), [on("src/l.ts").v("url", 3)], 3) }] })],
    });
    const { out } = read(facts);
    expect(out.requests.map((fact) => [fact.pathTemplate, fact.provenance.path])).toEqual([["/items/{id}", "local"]]);
  });
});

describe("TypeScript sink rows", () => {
  it("reads each HTTP library's verb and path from the row, and no row is anything but manual", () => {
    const file = (name: string) => on(`src/${name}.ts`);
    const g = file("got");
    const k = file("ky");
    const h = file("https");
    const s = file("superagent");
    const u = file("undici");
    const x = file("axios");
    const facts = program("ts", {
      fns: [
        fn(g.file, "viaGot", { params: ["body"], body: [ret(g.call(g.path("got.post"), [g.lit("https://api.example.com/v1/a"), obj({ json: param(0, "body") })], 2))] }),
        fn(k.file, "viaKy", { body: [ret(k.call(k.v("ky"), [k.lit("/b"), obj({ method: k.lit("patch") })], 2))] }),
        fn(h.file, "viaHttps", { body: [ret(h.call(h.path("https.request"), [obj({ hostname: h.lit("api.example.com"), path: h.lit("/c"), method: h.lit("DELETE") })], 2))] }),
        fn(s.file, "viaSuperagentVerb", { body: [ret(s.call(s.path("request.put"), [s.lit("/d")], 2))] }),
        fn(s.file, "viaSuperagentCall", { body: [ret(s.call(s.v("superagent"), [s.lit("HEAD"), s.lit("/g")], 4))] }),
        fn(u.file, "viaUndici", { body: [ret(u.call(u.v("request"), [u.lit("https://api.example.com/e"), obj({ method: u.lit("POST"), query: obj({ page: u.lit("1") }) })], 2))] }),
        fn(x.file, "viaAxiosConfig", { body: [ret(x.call(x.v("axios"), [obj({ url: x.lit("/f"), method: x.lit("get"), params: obj({ q: x.lit("") }) })], 2))] }),
      ],
      imports: [
        imp(g.file, "got", "got", "default"),
        imp(k.file, "ky", "ky", "default"),
        imp(h.file, "https", "node:https", "*"),
        imp(s.file, "request", "superagent", "default"),
        imp(s.file, "superagent", "superagent", "default"),
        imp(u.file, "request", "undici"),
        imp(x.file, "axios", "axios", "default"),
      ],
    });
    const { out } = read(facts);
    expect(out.requests.map((fact) => `${fact.impl} ${fact.verb} ${fact.pathTemplate} ${fact.via.at(-1)?.rule}`).sort()).toEqual([
      "viaAxiosConfig GET /f ts/axios.call",
      "viaGot POST /v1/a ts/got.verb",
      "viaHttps DELETE /c ts/node-https.request",
      "viaKy PATCH /b ts/ky.call",
      "viaSuperagentCall HEAD /g ts/superagent.call",
      "viaSuperagentVerb PUT /d ts/superagent.verb",
      "viaUndici POST /e ts/undici.request",
    ]);
    expect(out.requests.find((fact) => fact.impl === "viaUndici")?.query).toEqual(["page"]);
    expect(out.requests.find((fact) => fact.impl === "viaGot")?.binding?.body).toEqual({ index: 0, name: "body" });
    expect(TS_SINKS.every((row) => row.provenance === "manual" && (row.language === "ts" || row.language === "js"))).toBe(true);
    expect(new Set(TS_SINKS.map((row) => row.id)).size).toBe(TS_SINKS.length);
  });

  it("reads options handed to a sink as a lambda that returns an object literal", () => {
    const vs = on("src/resources/files.ts");
    const lambdaId = `${vs.file}#<lambda>@3`;
    const facts = program("ts", {
      fns: [fn(vs.file, "<lambda>", { id: lambdaId, visibility: "private", line: 3, params: ["o"], body: [ret(obj({ method: vs.lit("post", 3) }, param(0, "o")))] })],
      classes: [classWith(vs.file, "Files", [(owner) => fn(vs.file, "search", { owner, line: 2, body: [ret(vs.call(vs.path("this._client.getAPIList"), [vs.lit("/files/search", 3), vs.v("Page", 3), lambda(lambdaId)], 3))] })])],
    });
    const { out } = read(facts);
    expect(out.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.provenance.verb}`)).toEqual(["POST /files/search literal"]);
  });
});

describe("TypeScript idioms of pinned public SDKs, read end to end with the old extractors off", () => {
  const REAL = resolve("test/fixtures/read/ts/real");
  const readDir = (dir: string): Promise<SdkModel> =>
    withFixtureCopy(dir, async (copy) => {
      const { model } = await readSdk(copy, { legacy: "off" });
      seen.push(...model.requests);
      return model;
    });
  const rows = (model: SdkModel): string[] => judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl} ${fact.provenance.verb}`);

  it("reads getAPIList's verb from the options a callback returns through Promise.resolve().then(), and a helper's typed client (openai-node)", async () => {
    const model = await readDir(join(REAL, "openai-node"));
    expect(rows(model).sort()).toEqual([
      "GET /organization/certificates Certificates.list constant",
      "POST /embeddings createEmbedding constant",
      "POST /organization/certificates/activate Certificates.activate summary",
    ]);
    expect(model.generator?.name).toBe("castiron");
    expect(model.unread).toEqual([]);
  });

  it("reads an enum verb in a namespace through two helpers and a fetch wrapper set in an init method (postmark.js)", async () => {
    const model = await readDir(join(REAL, "postmark"));
    expect(rows(model).sort()).toEqual(["GET /bounces ServerClient.getBounces summary", "PUT /bounces/{id}/activate ServerClient.activateBounce summary"]);
    expect(judgedRequests(model)[0]!.via.map((step) => step.rule)).toEqual(["self-call", "self-call", "field-ctor", "value", "ts/fetch"]);
    // The public transport takes its verb and path from the caller: a pass-through, not an unread site.
    expect(model.unread).toEqual([]);
  });

  it("follows a Promise executor with the locals it closes over to the runtime's own sink (stripe-node)", async () => {
    const model = await readDir(join(REAL, "stripe-node"));
    expect(rows(model).sort()).toEqual(["DELETE /v1/customers/{id} CustomerResource.del summary", "GET /v1/customers CustomerResource.list summary", "GET /v1/customers/{id} CustomerResource.retrieve summary"]);
    expect(judgedRequests(model)[0]!.via.map((step) => step.rule)).toEqual(["self-call", "callback", "ts/stripe-node.RequestSender._request"]);
    // RequestSender._request is what the row stands for: its own body reports nothing.
    expect(model.unread).toEqual([]);
  });

  it("reads Speakeasy's _createRequest options, pathToFunc and a #fragment, and stops at _do (dwolla-typescript)", async () => {
    const model = await readDir(join(REAL, "dwolla"));
    expect(model.generator?.name).toBe("speakeasy");
    expect(rows(model)).toEqual(["POST /funding-sources/{id}/micro-deposits fundingSourcesMicroDepositsInitiate summary"]);
    expect(model.unread).toEqual([]);
  });

  it("reads the request package inside a Promise executor inside a then() callback (segmentio, openapi-generator typescript-node)", async () => {
    const model = await readDir(join(REAL, "segmentio"));
    expect(rows(model)).toEqual(["GET /catalog/destinations/{destinationMetadataId} CatalogApi.getDestinationMetadata summary"]);
    expect(judgedRequests(model)[0]!.via.at(-1)?.rule).toBe("ts/request.call");
  });

  it("cuts a query string a helper builds off the path (resend-node broadcasts recipients)", async () => {
    expect(rows(await readDir(join(REAL, "resend-node")))).toEqual(["GET /broadcasts/{id}/recipients Broadcasts.recipients summary"]);
  });

  it("reads a path after an origin rebuilt from a URL's protocol and host (livekit client-sdk-js)", async () => {
    expect(rows(await readDir(join(REAL, "livekit")))).toEqual(["GET /settings/regions RegionUrlProvider.fetchRegionSettings summary"]);
  });

  it("types a field set from a constructor parameter by the package's new sites, reads a ternary verb, new URL, a regex replace and JSON.stringify", async () => {
    const model = await readDir(resolve("test/fixtures/read/ts/written/ctor-arg"));
    expect(rows(model)).toEqual(["GET /v1/customers Customers.list summary", "GET /v1/customers/{id} Customers.retrieve summary", "POST /v1/customers Customers.create summary", "GET /v1/orders Orders.list summary"]);
    expect(judgedRequests(model).find((fact) => fact.impl === "Customers.create")!.body).toEqual(["email", "name"]);
    expect(judgedRequests(model).find((fact) => fact.impl === "Orders.list")!.via[0]!.rule).toBe("ctor-arg");
    expect(model.unread).toEqual([]);
  });

  it("reads the transports of generated SDKs with no unread site of their own (adapt-v2 stainless-js and fern-js)", async () => {
    const stainless = await readDir(resolve("test/fixtures/adapt-v2/stainless-js"));
    expect(rows(stainless).sort()).toEqual(["GET /models/{model} Models.retrieve summary", "POST /chat/completions Completions.create summary", "POST /completions Completions.create summary"]);
    expect(stainless.unread).toEqual([]);
    expect(stainless.abstain).toBeUndefined();
    const fern = await readDir(resolve("test/fixtures/adapt-v2/fern-js"));
    expect(rows(fern).sort()).toEqual(["GET /fees FeesClient.list summary", "GET /users/{id} UsersClient.retrieve summary", "GET /users/{userId}/fees FeesClient.list summary"]);
    expect(fern.unread).toEqual([]);
  });

  it("turns a package wrapper whose verb and path do not reduce into dynamic-path sites, never drops them (bench harbor-partial)", async () => {
    const model = await readDir(resolve("bench/criteria/published-audit/fixtures/hand/partial/harbor-partial"));
    expect(rows(model)).toEqual(["GET /v1/health Harbor.health summary"]);
    const sites = model.unread.filter((site) => site.impl !== "Harbor.op");
    expect(sites.map((site) => site.reason)).toEqual(Array(9).fill("dynamic-path"));
    expect(sites.map((site) => site.impl).sort()).toEqual(["Harbor.createCustomer", "Harbor.createOrder", "Harbor.createShipment", "Harbor.getCustomer", "Harbor.getOrder", "Harbor.getShipment", "Harbor.listCustomers", "Harbor.listOrders", "Harbor.updateCustomer"]);
  });

  it("reports a verb-named call of an unknown receiver as name-guess-only at the method that passes the path, never as a fact", async () => {
    const model = await readSnippetModel("ts", {
      "client.ts": "export class Client {\n  constructor(private inner: any) {}\n  get(url: string) {\n    return this.inner.get(url);\n  }\n}\n",
      "users.ts": 'import { Client } from "./client";\nexport class Users {\n  constructor(private client: Client) {}\n  list() {\n    return this.client.get("/users");\n  }\n}\n',
    });
    expect(judgedRequests(model)).toEqual([]);
    expect(model.unread.map((site) => `${site.reason} ${site.pathPrefix} ${site.impl}`)).toEqual(["name-guess-only /users Users.list"]);
  });

  it("reads this.fetch as fetch only where the class defines no fetch of its own", async () => {
    const model = await readSnippetModel("js", {
      "x.js": "class Notes {\n  constructor(fetchImpl) { this.fetch = fetchImpl; }\n  list() { return this.fetch('/notes', { method: 'GET' }); }\n}\nclass Orders {\n  fetch(id) { return this.get(`/orders/${id}`); }\n  one(id) { return this.fetch(id); }\n}\n",
    });
    expect(rows(model)).toEqual(["GET /notes Notes.list literal"]);
  });
});

describe("cross-language builtins", () => {
  const x = on("src/x.ts");
  const env = (): EvalEnv => envFor();

  it("folds Go url.Parse, (*url.URL).Parse, .String() and url.JoinPath as URL values", () => {
    const facts = program("go", {
      fns: [
        fn("x.go", "f", {
          params: ["c", "id"],
          body: [
            { assign: "base", value: x.call(x.path("url.Parse"), [x.lit("https://api.example.com/v2/")], 2), line: 2 },
            { assign: "u", value: x.call(x.f(x.v("base", 3), "Parse"), [concat(x.lit("users/", 3), param(1, "id"))], 3), line: 3 },
          ],
        }),
      ],
    });
    const fnIR = facts.fns[0]!;
    const local = (name: string): Value => evaluate(x.v(name, 4), { fn: fnIR, facts, summaries: new Map(), bindings: new Map([["base", evaluate(x.call(x.path("url.Parse"), [x.lit("https://api.example.com/v2/")], 2), { fn: fnIR, facts, summaries: new Map(), bindings: new Map(), depth: 0 })]]), depth: 0 });
    expect(texts(local("base"))).toEqual(["https://api.example.com/v2/"]);
    const bindings = new Map<string, Value>([["base", local("base")]]);
    const goEnv: EvalEnv = { fn: fnIR, facts, summaries: new Map(), bindings, depth: 0 };
    expect(texts(evaluate(x.call(x.f(x.v("base"), "Parse"), [concat(x.lit("users/"), param(1, "id"))], 3), goEnv))).toEqual(["https://api.example.com/v2/users/{id}"]);
    expect(texts(evaluate(x.call(x.f(x.v("base"), "Parse"), [x.lit("/v3/teams")], 3), goEnv))).toEqual(["/v3/teams"]);
    expect(texts(evaluate(x.call(x.f(x.call(x.f(x.v("base"), "Parse"), [x.lit("a")], 3), "String"), [], 3), goEnv))).toEqual(["https://api.example.com/v2/a"]);
    expect(texts(evaluate(x.call(x.path("url.JoinPath"), [x.lit("https://h/v1"), x.lit("teams"), param(1, "id")], 3), goEnv))).toEqual(["https://h/v1/teams/{id}"]);
    // A module named like the method is no URL value: json.Parse is not folded.
    expect(evaluate(x.call(x.path("json.Parse"), [x.lit("/x")], 3), goEnv).t).toBe("unknown");
  });

  it("folds Python typing.cast(T, x) to x and Stainless path_template(template, **params) as a brace format, the latter only with the Stainless rows in use", () => {
    expect(texts(evaluate(x.call(x.path("typing.cast"), [x.v("Dict"), x.lit("/emails")], 2), env()))).toEqual(["/emails"]);
    expect(texts(evaluate(x.call(x.v("cast"), [x.v("Dict"), concat(x.lit("/emails/"), param(0, "id"))], 2), env()))).toEqual(["/emails/{id}"]);
    const template = x.call(x.v("path_template"), [x.lit("/files/{file_id}/content"), named("file_id", param(0, "file_id"))], 2);
    expect(texts(evaluate(template, { ...env(), generators: new Set(["stainless"]) }))).toEqual(["/files/{file_id}/content"]);
    expect(evaluate(template, env()).t).toBe("unknown");
  });

  it("folds promise and function methods: Promise.resolve(x).then(cb), p.catch(cb), f.bind(x), f.call(thisArg, ...args)", () => {
    const lambdaId = "src/x.ts#<lambda>@2";
    const facts = program("ts", { fns: [fn("src/x.ts", "f", { params: ["options"] }), fn("src/x.ts", "<lambda>", { id: lambdaId, visibility: "private", line: 2, params: ["o"], body: [ret(obj({ method: x.lit("post", 2) }, param(0, "o")))] })] });
    const base: EvalEnv = { fn: facts.fns[0]!, facts, summaries: new Map(), bindings: new Map(), depth: 0 };
    const resolved = x.call(x.path("Promise.resolve"), [param(0, "options")], 2);
    const then = evaluate(x.call(x.f(resolved, "then"), [lambda(lambdaId)], 2), base);
    expect(then.t === "obj" && texts(then.entries.method!)).toEqual(["post"]);
    expect(evaluate(x.call(x.f(x.lit("/a"), "catch"), [lambda(lambdaId)], 2), base)).toEqual(evaluate(x.lit("/a"), base));
    expect(evaluate(x.call(x.f(lambda(lambdaId), "bind"), [x.self()], 2), base)).toMatchObject({ t: "fn", fn: lambdaId });
    const called = evaluate(x.call(x.f(lambda(lambdaId), "call"), [x.self(), obj({})], 2), base);
    expect(called.t === "obj" && texts(called.entries.method!)).toEqual(["post"]);
  });

  it("applies a regular expression replace to literal parts, anchors to the ends only, and leaves a hole alone", () => {
    const regex = (source: string, flags = ""): Expr => x.neu("RegExp", [x.lit(source), x.lit(flags)], 1);
    const strip = (value: Expr): string[] => texts(evaluate(x.call(x.f(value, "replace"), [regex("\\/$"), x.lit("")], 1), env()));
    expect(strip(x.lit("https://api.example.com/"))).toEqual(["https://api.example.com"]);
    expect(strip(concat(x.lit("https://api.example.com/v1/"), param(0, "path")))).toEqual(["https://api.example.com/v1/{path}"]);
    expect(strip(cond(x.v("baseUrl"), x.lit("https://h/")))).toEqual(["https://h", "{baseUrl}"]);
    // A replacement the reader cannot see makes the matched part unknown.
    expect(texts(evaluate(x.call(x.f(x.lit("/a/{id}"), "replace"), [regex("\\{(\\w+)\\}", "g"), x.v("fill")], 1), env()))).toEqual(["?replace with a function or a computed value"]);
  });

  it("reads new URL(path) and new URL(path, base) as the URL text, unless the package defines its own URL class", () => {
    expect(texts(evaluate(x.neu("URL", [concat(x.lit("https://h/v1"), param(0, "path"))], 1), env()))).toEqual(["https://h/v1{path}"]);
    expect(texts(evaluate(x.neu("URL", [x.lit("teams"), x.lit("https://h/v1")], 1), env()))).toEqual(["https://h/v1/teams"]);
    expect(texts(evaluate(x.neu("URL", [x.lit("/teams"), x.lit("https://h/v1")], 1), env()))).toEqual(["/teams"]);
  });

  it("picks the branch a known test selects, stops a || b and a ?? b at a known operand, and keeps every branch otherwise", () => {
    const ternary = (test: Expr): Expr => ({ k: "cond", branches: [x.lit("POST"), x.lit("GET")], test });
    expect(texts(evaluate(ternary(x.lit("post")), env()))).toEqual(["POST"]);
    expect(texts(evaluate(ternary(nul()), env()))).toEqual(["GET"]);
    expect(texts(evaluate(ternary(param(0, "m")), env()))).toEqual(["GET", "POST"]);
    const or = (...branches: Expr[]): Expr => ({ k: "cond", branches, short: "or" });
    const nullish = (...branches: Expr[]): Expr => ({ k: "cond", branches, short: "nullish" });
    expect(texts(evaluate(or(x.lit("post"), x.lit("GET")), env()))).toEqual(["post"]);
    expect(texts(evaluate(or(x.lit(""), x.lit("GET")), env()))).toEqual(["GET"]);
    expect(texts(evaluate(nullish(x.lit(""), x.lit("GET")), env()))).toEqual([""]);
    expect(texts(evaluate(nullish(nul(), x.lit("GET")), env()))).toEqual(["GET"]);
    expect(texts(evaluate(nullish(param(0, "m"), x.lit("GET")), env()))).toEqual(["GET", "{m}"]);
  });
});

describe("provenance", () => {
  it("never gives a fact with a name-guess field", () => {
    // Runs last in this file: every fact the idioms above produced.
    expect(seen.length).toBeGreaterThan(15);
    expect(seen.filter(hasNameGuess)).toEqual([]);
    for (const fact of seen) expect(Object.values(fact.provenance)).not.toContain("name-guess");
  });
});

describe("stripe-node's published build: compiled JavaScript with no types", () => {
  // stripe 23.1.0 on npm calls this._stripe._requestSender._request(...) from StripeResource, where _stripe is
  // a constructor argument and nothing is typed: the row keyed on the RequestSender class never bound, and
  // 602 sites were unresolved. The row also takes the receiver's own name, stripe-node's field _requestSender.
  it("reads a resource method through the untyped _requestSender field", async () => {
    const facts = await readSnippet("js", {
      "package.json": JSON.stringify({ name: "stripe", main: "stripe.js" }),
      "stripe.js": 'const resources = require("./resources");\nconst { RequestSender } = require("./RequestSender");\nclass Stripe {\n  constructor(key) {\n    this._requestSender = new RequestSender(this);\n    for (const name in resources) this[name.toLowerCase()] = new resources[name](this);\n  }\n}\nmodule.exports = { Stripe };\n',
      "resources.js": 'const { Customers } = require("./resources/Customers");\nmodule.exports = { Customers };\n',
      "RequestSender.js": "class RequestSender {\n  constructor(stripe) { this._stripe = stripe; }\n  _request(method, host, path, data) { return this._stripe.getApiField('httpClient').makeRequest(host, path, method, data); }\n}\nmodule.exports = { RequestSender };\n",
      "StripeResource.js": "class StripeResource {\n  constructor(stripe) { this._stripe = stripe; }\n  _call(method, path, data) { return this._stripe._requestSender._request(method, null, path, data); }\n}\nmodule.exports = { StripeResource };\n",
      "resources/Customers.js": 'const { StripeResource } = require("../StripeResource");\nclass Customers extends StripeResource {\n  retrieve(id) { return this._call("GET", `/v1/customers/${id}`); }\n  create(params) { return this._call("POST", "/v1/customers", params); }\n}\nmodule.exports = { Customers };\n',
    });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`).sort()).toEqual(["GET /v1/customers/{id} Customers.retrieve", "POST /v1/customers Customers.create"]);
  });
});

describe("regular expressions taken from the source", () => {
  it("runs only patterns whose backtracking is bounded", () => {
    for (const unsafe of ["(a+)+$", "(a*)*b", "(a|aa)+", "^(\\w+\\s?)*$", "(x+x+)+y", "(.)\\1"]) expect(safePattern(unsafe)).toBe(false);
    for (const safe of ["^/+", "/+$", "\\{[^}]+\\}", "(v1|v2)/", "^(https?:)?//[^/]+", "[a-z]+(?:_[a-z]+)?"]) expect(safePattern(safe)).toBe(true);
  });

  it("leaves a catastrophic pattern unfolded and still folds a plain one, well inside the deadline", async () => {
    const started = Date.now();
    const model = await readSnippetModel("js", {
      "package.json": JSON.stringify({ name: "acme", main: "index.js" }),
      "index.js": `const axios = require("axios");\nclass Client {\n  list() { return axios.get("https://api.example.test/v1/${"a".repeat(60)}!".replace(/(a+)+$/, "")); }\n  trimmed() { return axios.get("//v1/things".replace(/^\\/+/, "/")); }\n}\nmodule.exports = { Client };\n`,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /v1/things"]);
    expect(model.unread.map((site) => `${site.reason} ${site.impl}`)).toEqual(["dynamic-path Client.list"]);
  });
});
