import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { matchTemplate } from "../src/match/template.js";
import { answerKeyRecall } from "../src/read/answer-key.js";
import { assemble, regionOf, resourceOf, type ProducerOutput } from "../src/read/assemble.js";
import { buildWitness } from "../src/read/claims/witness.js";
import { readSdk } from "../src/read/index.js";
import { toRouteExtraction } from "../src/read/legacy/routes-view.js";
import { referenceBasePaths, referenceFromConsensus, referenceFromDocs, referenceFromSpec, referenceOperations, referenceTable } from "../src/read/reference.js";
import { loadSpecView } from "../src/read/spec-view.js";
import { isJudged, judgedRequests, PROVENANCE_ORDER, requestId, weakestProvenance, type RequestFact, type UnreadSite } from "../src/read/model.js";
import { readSnippetModel } from "./helpers/read.js";

const DIR = resolve("test/fixtures/read/core/model");

describe("model helpers", () => {
  it("orders provenance strongest first and takes the weakest of a fact's fields", () => {
    expect(PROVENANCE_ORDER).toEqual(["observed", "manifest", "literal", "constant", "local", "summary", "dialect", "name-guess"]);
    expect(weakestProvenance(["literal", "local"])).toBe("local");
    expect(weakestProvenance(["manifest", "name-guess", "observed"])).toBe("name-guess");
    expect(weakestProvenance(["observed"])).toBe("observed");
    expect(weakestProvenance([])).toBe("name-guess");
  });

  it("ids a request by its site, verb, shape and impl", () => {
    const id = requestId({ site: { file: "a.js", line: 3 }, verb: "GET", shape: "GET /v1/users", impl: "Users.list" });
    expect(id).toMatch(/^rq_[0-9a-f]{12}$/);
    expect(requestId({ site: { file: "a.js", line: 3 }, verb: "GET", shape: "GET /v1/users", impl: "Users.list" })).toBe(id);
    expect(requestId({ site: { file: "a.js", line: 4 }, verb: "GET", shape: "GET /v1/users", impl: "Users.list" })).not.toBe(id);
  });

  it("finds the resource of a path after a base path and a version segment", () => {
    expect(resourceOf("/v1/customers/{id}")).toBe("customers");
    expect(resourceOf("/api/v2/forms/{id}", ["/api"])).toBe("forms");
    expect(resourceOf("/2023-10-16/charges")).toBe("charges");
    expect(resourceOf("/{workspace}/items")).toBe("");
    expect(regionOf("/{workspace}/items", { file: "src/items.ts", line: 4 })).toBe("file:src/items.ts");
  });
});

describe("readSdk", () => {
  // A name-guessed fact comes only from the old extractors (finalize.ts verbFrom "name"), which still read Ruby, PHP
  // and Java next to their tree-sitter frontends (legacy: "dual" keeps the snippet helper on them). The JavaScript fixture these cases used is read
  // by the TypeScript frontend now (last case).
  const LEDGER = {
    "ledger.gemspec": 'Gem::Specification.new do |s|\n  s.name = "ledger-model"\n  s.version = "1.2.0"\nend\n',
    "lib/orders.rb": 'class Orders\n  def list\n    @client.get("/v1/orders")\n  end\n  def create(body)\n    @client.post("/v1/orders", body)\n  end\nend\n',
    "lib/users.rb": 'class Users\n  def list\n    @client.get("/v1/users")\n  end\n  def history\n    @client.get_api_list("/v1/users/history")\n  end\n  def raw(path)\n    @client.get(path.call)\n  end\nend\n',
  };

  it("keeps a name-guessed request in the model, marked, and counts it as unread", async () => {
    const model = await readSnippetModel("ruby", LEDGER, { legacy: "dual" });
    expect(model.schema).toBe("lockstep.sdk-model/v1");
    expect(model).toMatchObject({ label: "ledger-model", kind: "sdk", languages: ["ruby"], producers: ["evaluator", "legacy-extractor"], package: { registry: "rubygems", name: "ledger-model" } });
    expect(model.requests.map((fact) => `${fact.shape} ${fact.impl} ${fact.provenance.verb}/${fact.provenance.path}`)).toEqual([
      "GET /v1/orders Orders.list literal/literal",
      "POST /v1/orders Orders.create literal/literal",
      "GET /v1/users Users.list literal/literal",
      "GET /v1/users/history Users.history name-guess/literal",
    ]);
    expect(judgedRequests(model).map((fact) => fact.shape)).toEqual(["GET /v1/orders", "POST /v1/orders", "GET /v1/users"]);
    expect(model.unread.map((site) => `${site.site.file}:${site.site.line} ${site.reason} ${site.region} ${site.pathPrefix ?? "-"}`)).toEqual([
      "lib/users.rb:6 name-guess-only users /v1/users/history",
      "lib/users.rb:9 dynamic-path file:lib/users.rb -",
    ]);
    expect(model.regions).toEqual([
      { region: "file:lib/users.rb", facts: 0, unread: 1, unknownPathUnread: 1, closed: false },
      { region: "orders", facts: 2, unread: 0, unknownPathUnread: 0, closed: true },
      { region: "users", facts: 1, unread: 1, unknownPathUnread: 0, closed: false },
    ]);
    expect(model.sites).toEqual({ graph: 3, package: 5, witnessedUnread: 0 });
    expect(model.graphShare).toBe(0.6);
    expect(isJudged(model)).toBe(false);
    expect(model.abstain?.code).toBe("call-style-unread");
    expect(model.requests[0]!.via).toEqual([{ at: { file: "lib/orders.rb", line: 3 }, symbol: "client.get", rule: "legacy-extractor:high" }]);
  });

  it("shows only judged requests as call sites in the routes view, and a guess as an unread site", async () => {
    const view = toRouteExtraction(await readSnippetModel("ruby", LEDGER, { legacy: "dual" }));
    expect(view.callSites.map((site) => `${site.shape} ${site.method}`)).toEqual(["GET /v1/orders Orders.list", "POST /v1/orders Orders.create", "GET /v1/users Users.list"]);
    expect(view.unparsed.map((site) => `${site.method} ${site.reason}`)).toEqual(["Users.history verb-unknown", "Users.raw dynamic-path"]);
    expect(view.confidence).toMatchObject({ level: "low", extracted: 3, unparsed: 2, ratio: 0.6 });
    expect(view.confidence.methodRatio).toBeUndefined();
    expect(view.confidence.basis).toMatch(/^Not judged \(call-style-unread\): 3 of 5 sites read/);
  });

  it("OLD the JavaScript fixture gave the same four facts through the old extractor; NEW the TypeScript frontend makes no fact of a verb-named call on an untyped this.client", async () => {
    const { model } = await readSdk(DIR);
    expect(model).toMatchObject({ label: "ledger-model", languages: ["js"], producers: ["evaluator"] });
    expect(model.requests).toEqual([]);
    expect(model.unread.map((site) => `${site.site.file}:${site.site.line} ${site.reason} ${site.impl}`)).toEqual([
      "src/orders.js:3 name-guess-only Orders.list",
      "src/orders.js:4 name-guess-only Orders.create",
      "src/users.js:3 name-guess-only Users.list",
    ]);
    expect(model.abstain?.code).toBe("call-style-unread");
  });
});

describe("assemble", () => {
  const fact = (over: Partial<RequestFact>): RequestFact => ({
    id: "rq_1", verb: "GET", pathTemplate: "/v1/users", shape: "GET /v1/users", segments: [], prefixUnknown: false, query: [], body: [], paramsOpen: false,
    impl: "Users.list", site: { file: "src/users.js", line: 3 }, via: [{ at: { file: "src/users.js", line: 3 }, rule: "a" }],
    provenance: { verb: "literal", path: "literal" }, alternatives: 1, language: "js", region: "", ...over,
  });
  const unread = (over: Partial<UnreadSite>): UnreadSite => ({ site: { file: "src/users.js", line: 9 }, callee: "c", impl: "Users.raw", reason: "dynamic-path", snippet: "", language: "js", region: "", ...over });
  const context = { files: [], skipped: [], witness: buildWitness([]), answerKeys: [], otherLanguages: {}, ms: 0 };
  const identity = { source: "x", label: "x", kind: "sdk" as const, languages: ["js" as const] };

  it("merges one request read by two producers, keeps the stronger provenance and both via chains", () => {
    const dialect: ProducerOutput = { producer: "dialect", requests: [fact({ provenance: { verb: "dialect", path: "dialect" }, via: [{ at: { file: "src/users.js", line: 3 }, rule: "pack-rule" }] })], unread: [] };
    const legacy: ProducerOutput = { producer: "legacy-extractor", requests: [fact({})], unread: [unread({ site: { file: "src/users.js", line: 3 } }), unread({ impl: "Users.list", site: { file: "src/users.js", line: 20 } }), unread({})] };
    const model = assemble(identity, [dialect, legacy], context);
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]!.provenance).toEqual({ verb: "literal", path: "literal" });
    expect(model.requests[0]!.via.map((step) => step.rule)).toEqual(["a", "pack-rule"]);
    expect(model.producers).toEqual(["dialect", "legacy-extractor"]);
    // The legacy unread site on the dialect fact's line, and the only unread site of an impl the dialect read, are resolved.
    expect(model.unread.map((site) => `${site.impl}:${site.site.line}`)).toEqual(["Users.raw:9"]);
  });

  it("resolves the one unread site of a function another producer read, by its name in its own file when the name repeats", () => {
    // Generated code repeats a function name in every file (Speakeasy's $do in each funcs/*.ts).
    const inFile = (file: string, line: number) => ({ site: { file, line }, via: [{ at: { file, line }, rule: "pack-rule" }], impl: "$do" });
    const dialect: ProducerOutput = { producer: "dialect", requests: [fact({ ...inFile("src/funcs/a.ts", 4), id: "rq_a" }), fact({ ...inFile("src/funcs/b.ts", 4), id: "rq_b", shape: "GET /v1/b", pathTemplate: "/v1/b" })], unread: [] };
    const evaluator: ProducerOutput = {
      producer: "evaluator",
      requests: [],
      unread: [unread({ impl: "$do", site: { file: "src/funcs/a.ts", line: 9 } }), unread({ impl: "$do", site: { file: "src/funcs/b.ts", line: 9 } }), unread({ impl: "$do", site: { file: "src/funcs/c.ts", line: 9 } })],
    };
    const model = assemble(identity, [dialect, evaluator], context);
    // a.ts and b.ts are read by the pack; c.ts holds a $do no producer read.
    expect(model.unread.map((site) => `${site.site.file}:${site.site.line}`)).toEqual(["src/funcs/c.ts:9"]);
    // Two unread sites of one function in one file both stay.
    const twice: ProducerOutput = { ...evaluator, unread: [unread({ impl: "$do", site: { file: "src/funcs/a.ts", line: 9 } }), unread({ impl: "$do", site: { file: "src/funcs/a.ts", line: 12 } })] };
    expect(assemble(identity, [dialect, twice], context).unread).toHaveLength(2);
  });

  it("drops a table rule's dynamic-path record inside a call another producer read through, and nothing else", () => {
    // Fern Go: c.caller.Call(ctx, &core.CallParams{URL: endpointURL, ...}) at line 40, the record at line 43.
    const evaluator: ProducerOutput = { producer: "evaluator", requests: [fact({ impl: "List", site: { file: "client.go", line: 60 }, via: [{ at: { file: "client.go", line: 40 }, rule: "go/fern" }] })], unread: [] };
    const table: ProducerOutput = {
      producer: "table",
      requests: [],
      unread: [unread({ impl: "ctx", site: { file: "client.go", line: 43 } }), unread({ impl: "ctx", site: { file: "client.go", line: 80 } }), unread({ impl: "ctx", reason: "verb-unknown", site: { file: "client.go", line: 44 } })],
    };
    expect(assemble(identity, [evaluator, table], context).unread.map((site) => `${site.site.line} ${site.reason}`)).toEqual(["80 dynamic-path", "44 verb-unknown"]);
  });

  it("never merges a name-guessed request into a read one, and keeps two sites of one producer apart", () => {
    const guessed: ProducerOutput = { producer: "dialect", requests: [fact({ provenance: { verb: "name-guess", path: "literal" } })], unread: [] };
    const legacy: ProducerOutput = { producer: "legacy-extractor", requests: [fact({}), fact({ site: { file: "src/users.js", line: 7 } })], unread: [] };
    const model = assemble(identity, [guessed, legacy], context);
    expect(model.requests.map((request) => `${request.provenance.verb}:${request.site.line}`)).toEqual(["name-guess:3", "literal:3", "literal:7"]);
    expect(model.sites).toEqual({ graph: 2, package: 2, witnessedUnread: 0 });
  });

  it("opens every region with a fact in the folder of a skipped file", () => {
    const legacy: ProducerOutput = { producer: "legacy-extractor", requests: [fact({}), fact({ shape: "GET /v1/orders", pathTemplate: "/v1/orders", impl: "Orders.list", site: { file: "lib/orders.js", line: 2 } })], unread: [] };
    const model = assemble(identity, [legacy], { ...context, skipped: [{ file: "src/huge.js", bytes: 99, reason: "too-large" }] });
    expect(model.regions.map((region) => `${region.region} ${region.closed}`)).toEqual(["file:src/huge.js false", "orders true", "users false"]);
  });
});

describe("answer keys and references", () => {
  const fact = (verb: "GET" | "POST", path: string, provenance: RequestFact["provenance"] = { verb: "literal", path: "literal" }): RequestFact => ({
    id: "rq_1", verb, pathTemplate: path, shape: `${verb} ${path}`, segments: [], prefixUnknown: false, query: [], body: [], paramsOpen: false,
    impl: "X.y", site: { file: "x.ts", line: 1 }, via: [{ at: { file: "x.ts", line: 1 }, rule: "t" }], provenance, alternatives: 1, language: "ts", region: "x",
  });

  it("measures how much of an answer key the read requests cover, a hole standing for a literal row", () => {
    const key = { kind: "endpoint-table" as const, source: "README.md", operations: [
      { verb: "GET" as const, path: "/v1/stats/outbound/opens" },
      { verb: "GET" as const, path: "/v1/stats/outbound/bounces" },
      { verb: "POST" as const, path: "/v1/emails" },
      { verb: "GET" as const, path: "/v1/emails/{id}" },
    ] };
    const requests = [fact("GET", "/stats/outbound/{type}"), fact("POST", "/emails"), fact("GET", "/v1/domains"), fact("GET", "/v1/emails/{id}", { verb: "name-guess", path: "literal" })];
    expect(answerKeyRecall(requests, key, ["/v1"])).toEqual({ kind: "endpoint-table", source: "README.md", operations: 4, matched: 3, extra: 1, recall: 0.75 });
    expect(answerKeyRecall([], { ...key, operations: [] })).toMatchObject({ operations: 0, recall: 0 });
  });

  it("builds a docs reference with one row per verb and shape, and a table over it", () => {
    const reference = referenceFromDocs({ source: "https://docs.ledger.test", filesRead: 3, hosts: [], notes: [], endpoints: [
      { verb: "GET", path: "/user/{id}", shape: "GET /user/{}", query: ["fields"], body: [], file: "https://docs.ledger.test/users", line: 4, snippet: "GET /user/{id}", notation: "verb-path", context: "code" },
      { verb: "GET", path: "/user/{userId}", shape: "GET /user/{}", query: [], body: [], file: "users.md", line: 9, snippet: "GET /user/{userId}", notation: "verb-path", context: "code" },
      { verb: "POST", path: "/user", shape: "POST /user", query: [], body: ["name"], file: "users.md", line: 12, snippet: "POST /user", notation: "curl", context: "code" },
    ] });
    expect(reference).toMatchObject({ kind: "docs-derived", docs: { operations: 2, pagesRead: 3, source: "https://docs.ledger.test" } });
    expect(referenceBasePaths(reference)).toEqual([]);
    const match = matchTemplate(referenceTable(reference), "GET", "/user/{x}")[0];
    expect(match?.kind === "exact" ? match.value : undefined).toMatchObject({ key: "GET /user/{id}", queryParams: ["fields"], source: { url: "https://docs.ledger.test/users" } });
    expect(referenceFromConsensus([])).toEqual({ kind: "sdk-consensus", operations: [], quorum: 2, members: [] });
  });

  it("references a spec through its view, x-path and base paths included", () => {
    const view = loadSpecView([resolve("test/fixtures/read/core/spec/accounting.yaml")]);
    const reference = referenceFromSpec(view);
    expect(referenceBasePaths(reference)).toEqual(["/api.xro/2.0"]);
    expect(referenceOperations(reference).find((operation) => operation.operationId === "getInvoiceAsPdf")).toMatchObject({ key: "GET /Invoices/{InvoiceID}/pdf", path: "/Invoices/{InvoiceID}" });
    expect(referenceTable(reference)).toBe(referenceTable(reference));
  });
});
