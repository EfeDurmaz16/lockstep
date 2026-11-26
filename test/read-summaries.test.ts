import { describe, expect, it } from "vitest";
import { resolveCalls } from "../src/read/eval/callgraph.js";
import { MAX_ROUNDS, emitSend, hostCut, queryCut, sendsOf, summarize } from "../src/read/eval/summaries.js";
import { toStr } from "../src/read/eval/values.js";
import { requestId } from "../src/read/model.js";
import { TS_SINKS } from "../src/read/sinks/ts.js";
import { assign, classWith, concat, cond, fn, imp, named, nul, obj, on, param, program, readFacts, ret, run, spread, type Stmt } from "./fixtures/read/eval/build.js";
import { GO_TEST_SINKS } from "./fixtures/read/eval/idioms.js";
import { readSnippetModel } from "./helpers/read.js";

const a = on("src/api.ts");

function pathTexts(value: ReturnType<typeof toStr>): string[] {
  return value.alts.map((alt) => alt.map((part) => ("lit" in part ? part.lit : "hole" in part ? `{${part.hole}${part.param ? `@${part.param.index}` : ""}}` : "?")).join("")).sort();
}

describe("summaries", () => {
  it("writes a summary in terms of the function's own parameters, and its return value", () => {
    const facts = program("ts", {
      fns: [
        fn(a.file, "itemPath", { visibility: "private", params: ["id"], body: [ret(concat(a.lit("/items/", 2), param(0, "id")))] }),
        fn(a.file, "send", { visibility: "private", params: ["method", "path", "body"], body: [run(a.call(a.v("fetch", 5), [param(1, "path"), obj({ method: param(0, "method"), body: param(2, "body") })], 5))] }),
      ],
    });
    const graph = resolveCalls(facts, TS_SINKS);
    const summaries = summarize(facts, graph, TS_SINKS);
    const itemPath = summaries.get("src/api.ts#itemPath")!;
    expect(itemPath.returns && pathTexts(toStr(itemPath.returns))).toEqual(["/items/{id@0}"]);
    const send = summaries.get("src/api.ts#send")!;
    expect(send.complete).toBe(true);
    expect(send.sends).toHaveLength(1);
    expect(send.sends[0]!.verb).toEqual({ param: { index: 0, name: "method", keyPath: undefined } });
    expect(pathTexts(send.sends[0]!.path)).toEqual(["{path@1}"]);
    expect(send.sends[0]!.via).toEqual([{ at: { file: a.file, line: 5 }, symbol: "fetch", rule: "ts/fetch" }]);
  });

  it("iterates a recursive component to a fixpoint when the summaries settle", () => {
    // ping and pong call each other with the same arguments; each also sends. Two rounds settle it.
    const facts = program("ts", {
      fns: [
        fn(a.file, "ping", { params: ["id"], body: [run(a.call(a.v("fetch", 2), [concat(a.lit("/ping/", 2), param(0, "id"))], 2)), run(a.call(a.v("pong", 3), [param(0, "id")], 3))] }),
        fn(a.file, "pong", { visibility: "private", params: ["id"], body: [run(a.call(a.v("fetch", 6), [concat(a.lit("/pong/", 6), param(0, "id"))], 6)), run(a.call(a.v("ping", 7), [param(0, "id")], 7))] }),
      ],
    });
    const { graph, summaries, out } = readFacts(facts);
    expect(graph.sccs.find((component) => component.length === 2)).toEqual(["src/api.ts#ping", "src/api.ts#pong"]);
    const ping = summaries.get("src/api.ts#ping")!;
    expect(ping.complete).toBe(true);
    expect(ping.unread).toEqual([]);
    expect(ping.sends.flatMap((send) => pathTexts(send.path)).sort()).toEqual(["/ping/{id@0}", "/pong/{id@0}"]);
    expect(out.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`).sort()).toEqual(["GET /ping/{id} ping", "GET /pong/{id} ping"]);
  });

  it(`marks every member of a component that does not settle in ${MAX_ROUNDS} rounds incomplete, reason budget`, () => {
    const facts = program("ts", {
      fns: [
        fn(a.file, "down", { params: ["path"], body: [run(a.call(a.v("fetch", 2), [param(0, "path")], 2)), run(a.call(a.v("up", 3), [concat(param(0, "path"), a.lit("/a", 3))], 3))] }),
        fn(a.file, "up", { visibility: "private", params: ["path"], body: [run(a.call(a.v("down", 6), [concat(param(0, "path"), a.lit("/b", 6))], 6))] }),
      ],
    });
    const { summaries } = readFacts(facts);
    for (const id of ["src/api.ts#down", "src/api.ts#up"]) {
      const summary = summaries.get(id)!;
      expect(summary.complete).toBe(false);
      expect(summary.unread.filter((site) => site.reason === "budget")).toHaveLength(1);
    }
  });

  it("binds positional, keyword, default and variadic arguments from the callee's own signature", () => {
    const facts = program("ts", {
      fns: [
        fn(a.file, "send", {
          visibility: "private",
          params: ["path", { name: "method", default: a.lit("GET", 1) }, { name: "rest", variadic: true }],
          body: [run(a.call(a.v("fetch", 2), [param(0, "path"), obj({ method: param(1, "method") })], 2))],
        }),
        fn(a.file, "byPosition", { body: [run(a.call(a.v("send", 5), [a.lit("/p", 5), a.lit("PUT", 5)], 5))] }),
        fn(a.file, "byKeyword", { body: [run(a.call(a.v("send", 8), [named("method", a.lit("PATCH", 8)), named("path", a.lit("/k", 8))], 8))] }),
        fn(a.file, "byDefault", { body: [run(a.call(a.v("send", 11), [a.lit("/d", 11)], 11))] }),
        fn(a.file, "bySpread", { params: ["args"], body: [run(a.call(a.v("send", 14), [spread(param(0, "args"))], 14))] }),
      ],
    });
    const { out } = readFacts(facts);
    expect(out.requests.map((fact) => `${fact.impl} ${fact.verb} ${fact.pathTemplate}`).sort()).toEqual(["byDefault GET /d", "byKeyword PATCH /k", "byPosition PUT /p"]);
    // A spread of an unknown list leaves the path unknown: an unread site, never a guess.
    expect(out.unread.map((site) => `${site.impl} ${site.reason}`)).toEqual(["bySpread dynamic-path"]);
  });

  it("evaluates branch assignments to alternatives and append assignments to an extended value", () => {
    const facts = program("ts", {
      fns: [
        fn(a.file, "get", {
          params: ["id", "expand"],
          body: [
            assign("path", a.lit("/orders", 2), 2),
            assign("path", concat(a.lit("/", 4), param(0, "id")), 4, { append: true }),
            assign("path", a.lit("/full", 6), 6, { branch: 1, append: true }),
            run(a.call(a.v("fetch", 8), [a.v("path", 8)], 8)),
          ],
        }),
      ],
    });
    const { out } = readFacts(facts);
    // An `if` with no `else`: the value before the conditional stays an alternative.
    expect(out.requests.map((fact) => fact.pathTemplate).sort()).toEqual(["/orders/{id}", "/orders/{id}/full"]);
    expect(out.requests.every((fact) => fact.alternatives === 2)).toBe(true);
  });
});

describe("assignments as frontends write them", () => {
  const paths = (body: Stmt[], params: string[] = []) =>
    readFacts(program("ts", { fns: [fn(a.file, "go", { params, body })] }))
      .out.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`)
      .sort();

  it("reads the TypeScript frontend's encoding: one branch id per arm, a dead earlier value dropped", () => {
    // let path = "/orders"; if (x) path = "/orders/open"; else path = "/orders/closed"; fetch(path)
    expect(paths([assign("path", a.lit("/orders", 2), 2), assign("path", a.lit("/orders/open", 4), 4, { branch: 1 }), assign("path", a.lit("/orders/closed", 6), 6, { branch: 2 }), run(a.call(a.v("fetch", 8), [a.v("path", 8)], 8))])).toEqual([
      "GET /orders/closed",
      "GET /orders/open",
    ]);
    // if (x) path += "/open" with no else: the frontend writes path = path in the arm that does nothing.
    expect(paths([assign("path", a.lit("/orders", 2), 2), assign("path", a.lit("/open", 4), 4, { branch: 1, append: true }), assign("path", a.v("path", 5), 5, { branch: 2 }), run(a.call(a.v("fetch", 7), [a.v("path", 7)], 7))])).toEqual([
      "GET /orders",
      "GET /orders/open",
    ]);
    // Appends in sibling arms each start from the value before the conditional.
    expect(paths([assign("path", a.lit("/o", 2), 2), assign("path", a.lit("/a", 4), 4, { branch: 1, append: true }), assign("path", a.lit("/b", 6), 6, { branch: 2, append: true }), run(a.call(a.v("fetch", 8), [a.v("path", 8)], 8))])).toEqual([
      "GET /o/a",
      "GET /o/b",
    ]);
    // path = path + "/b" in the second arm reads the value from before the conditional, not the first arm's.
    expect(paths([assign("path", a.lit("/o", 2), 2), assign("path", concat(a.v("path", 4), a.lit("/a", 4)), 4, { branch: 1 }), assign("path", concat(a.v("path", 6), a.lit("/b", 6)), 6, { branch: 2 }), run(a.call(a.v("fetch", 8), [a.v("path", 8)], 8))])).toEqual([
      "GET /o/a",
      "GET /o/b",
    ]);
  });

  it("reads the tree-sitter walker's encoding: branch per conditional, arm per arm; a one-arm loop body keeps the earlier value", () => {
    expect(paths([assign("path", a.lit("/o", 2), 2), assign("path", a.lit("/x", 4), 4, { branch: 1, arm: 0 }), assign("path", a.lit("/y", 6), 6, { branch: 1, arm: 1 }), run(a.call(a.v("fetch", 8), [a.v("path", 8)], 8))])).toEqual(["GET /x", "GET /y"]);
    expect(paths([assign("path", a.lit("/o", 2), 2), assign("path", a.lit("/more", 4), 4, { branch: 3, arm: 0, append: true }), run(a.call(a.v("fetch", 8), [a.v("path", 8)], 8))])).toEqual(["GET /o", "GET /o/more"]);
  });

  it("keeps a parameter glued into the query out of the pass-through rule", () => {
    expect(paths([run(a.call(a.v("fetch", 2), [concat(a.lit("/customers/search?q=", 2), param(0, "query"))], 2))], ["query"])).toEqual(["GET /customers/search"]);
  });

  it("does not pair verbs and paths chosen by one condition: an unread site, not a cross product", () => {
    const facts = program("ts", {
      fns: [
        fn(a.file, "remove", {
          params: ["id", "hard"],
          body: [
            assign("verb", cond(a.lit("DELETE", 2), a.lit("POST", 2)), 2),
            run(a.call(a.v("fetch", 3), [cond(concat(a.lit("/c/", 3), param(0, "id")), concat(a.lit("/c/", 3), param(0, "id"), a.lit("/deactivate", 3))), obj({ method: a.v("verb", 3) })], 3)),
          ],
        }),
      ],
    });
    const { out } = readFacts(facts);
    expect(out.requests).toEqual([]);
    expect(out.unread.map((site) => `${site.impl} ${site.reason} ${site.pathPrefix}`)).toEqual(["remove verb-unknown /c"]);
  });

  it("reads an entry set on a local object (options.method = 'POST') and a record literal's named fields", () => {
    expect(paths([assign("opts", obj({}), 2), assign("opts.method", a.lit("POST", 3), 3), run(a.call(a.v("fetch", 4), [a.lit("/jobs", 4), a.v("opts", 4)], 4))])).toEqual(["POST /jobs"]);
    const go = on("client.go");
    const facts = program("go", {
      classes: [
        classWith(go.file, "Client", [
          (owner) => fn(go.file, "do", { owner, visibility: "private", line: 2, params: ["req"], body: [run(go.call(go.path("http.NewRequestWithContext"), [go.v("ctx", 3), go.f(param(0, "req"), "Method", 3), go.f(param(0, "req"), "Path", 3), nul()], 3))] }),
          (owner) => fn(go.file, "Update", { owner, line: 6, params: ["id"], body: [run(go.call(go.path("self.do"), [go.neu("Req", [named("Method", go.lit("PUT", 7)), named("Path", concat(go.lit("/items/", 7), param(0, "id")))], 7)], 7))] }),
        ]),
      ],
      imports: [imp(go.file, "http", "net/http", "*")],
    });
    expect(readFacts(facts, GO_TEST_SINKS).out.requests.map((fact) => `${fact.impl} ${fact.verb} ${fact.pathTemplate}`)).toEqual(["Client.Update PUT /items/{id}"]);
  });
});

describe("sendsOf emission", () => {
  const facts = program("ts", {
    classes: [
      classWith(a.file, "Orders", [
        (owner) => fn(a.file, "request", { owner, visibility: "private", line: 2, params: ["method", "path", "body"], body: [ret(a.call(a.v("fetch", 3), [param(1, "path"), obj({ method: param(0, "method"), body: param(2, "body") })], 3))] }),
        (owner) => fn(a.file, "create", { owner, line: 5, params: ["body"], body: [ret(a.call(a.path("this.request"), [a.lit("POST", 6), a.lit("/orders", 6), param(0, "body")], 6))] }),
        (owner) => fn(a.file, "retrieve", { owner, line: 8, params: ["id"], body: [ret(a.call(a.path("this.request"), [a.lit("GET", 9), concat(a.lit("/orders/", 9), param(0, "id"))], 9))] }),
        (owner) => fn(a.file, "get", { owner, line: 11, params: ["id"], body: [ret(a.call(a.path("this.retrieve"), [param(0, "id")], 12))] }),
        (owner) => fn(a.file, "search", { owner, line: 14, params: ["q"], body: [ret(a.call(a.path("this.request"), [a.lit("GET", 15), a.call(a.v("computePath", 15), [param(0, "q")], 15)], 15))] }),
        (owner) => fn(a.file, "custom", { owner, line: 17, params: ["verb"], body: [ret(a.call(a.path("this.request"), [param(0, "verb"), a.lit("/orders/custom", 18)], 18))] }),
        (owner) => fn(a.file, "raw", { owner, line: 20, params: ["method", "url"], body: [ret(a.call(a.path("this.request"), [param(0, "method"), param(1, "url")], 21))] }),
        (owner) => fn(a.file, "legacy", { owner, line: 23, body: [ret(a.call(a.path("this.transport.execute"), [a.lit("/orders/legacy", 24)], 24))] }),
        (owner) => fn(a.file, "ping", { owner, visibility: "private", line: 26, body: [ret(a.call(a.v("fetch", 27), [a.lit("/orders/ping", 27)], 27))] }),
        (owner) => fn(a.file, "check", { owner, line: 28, body: [ret(a.call(a.path("this.ping"), [], 29))] }),
      ]),
    ],
    fns: [fn(a.file, "orphanHelper", { visibility: "private", line: 30, body: [run(a.call(a.v("fetch", 31), [a.lit("/health", 31)], 31))] })],
  });
  const { out, summaries, graph } = readFacts(facts);

  it("emits facts at public methods and at functions nothing calls, never at a called private function", () => {
    const byImpl = out.requests.map((fact) => `${fact.impl} ${fact.verb} ${fact.pathTemplate}`).sort();
    expect(byImpl).toEqual(["Orders.check GET /orders/ping", "Orders.create POST /orders", "Orders.retrieve GET /orders/{id}", "orphanHelper GET /health"]);
    expect(out.requests.some((fact) => fact.impl === "Orders.request")).toBe(false);
  });

  it("keeps one fact when a public method reaches another public method's request (the one nearest the sink)", () => {
    expect(out.requests.filter((fact) => fact.pathTemplate === "/orders/{id}").map((fact) => fact.impl)).toEqual(["Orders.retrieve"]);
  });

  it("writes ids, bindings, params and provenance exactly as the model defines them", () => {
    const create = out.requests.find((fact) => fact.impl === "Orders.create")!;
    expect(create.id).toBe(requestId(create));
    expect(create.site).toEqual({ file: a.file, line: 3 });
    expect(create.via.map((step) => step.rule)).toEqual(["self-call", "ts/fetch"]);
    expect(create.binding).toEqual({ holes: [], body: { index: 0, name: "body" } });
    expect(create.paramsOpen).toBe(true);
    expect(create.provenance).toEqual({ verb: "summary", path: "summary" });
    expect(create.alternatives).toBe(1);
    expect(create.language).toBe("ts");
    const retrieve = out.requests.find((fact) => fact.impl === "Orders.retrieve")!;
    expect(retrieve.binding?.holes).toEqual([{ index: 0, name: "id" }]);
    expect(retrieve.region).toBe("orders");
  });

  it("turns a send it cannot read into an unread site: unknown path, unknown verb, an unbound transport", () => {
    const reasons = out.unread.map((site) => `${site.impl} ${site.reason}${site.pathPrefix ? ` ${site.pathPrefix}` : ""}`).sort();
    expect(reasons).toEqual(["Orders.custom verb-unknown /orders/custom", "Orders.legacy unresolved-callee /orders/legacy", "Orders.search dynamic-path"]);
    const legacy = out.unread.find((site) => site.reason === "unresolved-callee")!;
    expect(legacy.snippet).toBe('this.transport.execute("/orders/legacy")');
    expect(legacy.region).toBe("orders");
    expect(summaries.get("src/api.ts#Orders.legacy")!.complete).toBe(false);
    expect(graph.unresolved.map((item) => item.caller)).toEqual(["src/api.ts#Orders.legacy"]);
  });

  it("drops a public pass-through wrapper (whole path from the caller) and counts it toward a generic client", () => {
    expect(out.requests.some((fact) => fact.impl === "Orders.raw")).toBe(false);
    expect(out.unread.some((site) => site.impl === "Orders.raw")).toBe(false);
    expect(out.passThrough).toEqual([{ file: a.file, line: 20 }]);
  });

  it("emits one send as facts or an unread site through emitSend, the same rule sendsOf uses", () => {
    const retrieveFn = facts.fns.find((item) => item.name === "retrieve")!;
    const send = summaries.get(retrieveFn.id)!.sends[0]!;
    const emitted = emitSend(facts, retrieveFn, send);
    expect(emitted.passThrough).toBe(false);
    expect(emitted.requests.map((fact) => fact.id)).toEqual(out.requests.filter((fact) => fact.impl === "Orders.retrieve").map((fact) => fact.id));
  });

  it("is deterministic: the same facts give the same output", () => {
    const again = sendsOf(facts, summarize(facts, resolveCalls(facts, TS_SINKS), TS_SINKS), resolveCalls(facts, TS_SINKS));
    expect(JSON.stringify(again)).toBe(JSON.stringify(out));
  });
});

describe("paths a caller cannot see in full, and what is no request", () => {
  it("cuts a query or a fragment the reader cannot see, keeps a known query whole, and puts a placeholder for an unseen host", () => {
    expect(queryCut([{ lit: "/x/" }, { hole: "id" }, { lit: "?" }, { unknown: "qs" }])).toEqual([{ lit: "/x/" }, { hole: "id" }]);
    expect(queryCut([{ lit: "/x?limit=" }, { hole: "n" }])).toEqual([{ lit: "/x?limit=" }, { hole: "n" }]);
    expect(queryCut([{ lit: "/funding-sources/" }, { hole: "id" }, { lit: "/micro-deposits#initiate" }])).toEqual([{ lit: "/funding-sources/" }, { hole: "id" }, { lit: "/micro-deposits" }]);
    expect(hostCut([{ lit: "https://" }, { unknown: "host" }, { lit: "/bounces" }])).toEqual([{ lit: "https://host/bounces" }]);
    expect(hostCut([{ lit: "https://api.example.com/v1/" }, { unknown: "x" }])).toEqual([{ lit: "https://api.example.com/v1/" }, { unknown: "x" }]);
  });

  it("reads the path of an absolute URL whose host comes from options the reader cannot see", async () => {
    const model = await readSnippetModel("ts", { "x.ts": "export class C {\n  constructor(private options: any) {}\n  bounces() { return fetch(`https://${resolveHost(this.options)}/bounces`); }\n}\n" });
    expect(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /bounces"]);
  });

  it("reads a wrapper whose verb and path are both the caller's as a pass-through, also when a hook may rewrite the request", async () => {
    const model = await readSnippetModel("ts", {
      "x.ts": [
        "export class Http {",
        "  base = 'https://api.example.com';",
        "  hooks: Array<(r: string) => string> = [];",
        "  async request(method: string, path: string) {",
        "    let target = path;",
        "    for (const hook of this.hooks) target = await hook(target);",
        "    return fetch(`${this.base}/${target}`, { method });",
        "  }",
        "  list() { return this.request('GET', 'teams'); }",
        "}",
      ].join("\n"),
    });
    expect(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`)).toEqual(["GET /teams Http.list"]);
    expect(model.unread).toEqual([]);
  });

  it("never reads get or delete on a collection as a request: a Map field, a Map local, a parameter typed as a Map", async () => {
    const model = await readSnippetModel("ts", {
      "x.ts": [
        "export class Room {",
        "  private tracks: Map<string, string> = new Map();",
        "  constructor(private client: any) {}",
        "  a(id: string) { return this.tracks.get(`/t/${id}`); }",
        "  b(id: string) { const seen = new Set<string>(); seen.delete(`/s/${id}`); return this.client.get(`/rooms/${id}`); }",
        "  c(index: Map<string, string>, id: string) { return index.get(`/i/${id}`); }",
        "}",
      ].join("\n"),
    });
    expect(model.requests).toEqual([]);
    expect(model.unread.map((site) => `${site.reason} ${site.pathPrefix} ${site.impl}`)).toEqual(["name-guess-only /rooms Room.b"]);
  });

  it("runs a callback with the locals it closes over, and a function value through .call", async () => {
    const model = await readSnippetModel("ts", {
      "x.ts": [
        "export class Api {",
        "  send(path: string, init: { method: string }) { return fetch(`https://api.example.com${path}`, init); }",
        "  list(team: string) {",
        "    const path = `/teams/${team}/members`;",
        "    const init = { method: 'GET' };",
        "    return new Promise((resolve) => { this.send(path, init).then(resolve); });",
        "  }",
        "  remove(id: string) { return Api.prototype.send.call(this, `/members/${id}`, { method: 'DELETE' }); }",
        "}",
      ].join("\n"),
    });
    expect(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl} ${fact.via.map((step) => step.rule).join(">")}`).sort()).toEqual([
      "DELETE /members/{id} Api.remove fn-call>ts/fetch",
      "GET /teams/{team}/members Api.list callback>self-call>ts/fetch",
    ]);
  });

  it("cuts a long unread site's snippet to 160 characters, ending in ...", async () => {
    const long = "x".repeat(300);
    const model = await readSnippetModel("js", { "client.js": `// Synthetic.\nclass A {\n  go(p) { return fetch("https://api.example.test/${long}/" + p.id, { method: p.verb }); }\n}\nmodule.exports = { A };\n` });
    expect(model.unread.map((site) => [site.reason, site.snippet.length, site.snippet.endsWith("x...")])).toEqual([["verb-unknown", 160, true]]);
  });
});

describe("a transport that retries by handing itself to a promise callback", () => {
  // PagerDuty/pdjs@a10d3f18 src/common.ts:47: fetch_retry calls fetch inside new Promise((resolve, reject) => ...)
  // and calls itself again from a .then callback. The function and its callbacks are one component of the call
  // graph; their pending sites were not kept in the summaries, so fetch_retry read as sending nothing (quiet),
  // its callers never followed it, and the source ended no-http-sites with 0 requests and 0 unread sites.
  const files = (body: string): Record<string, string> => ({ "package.json": JSON.stringify({ name: "pd", main: "index.ts" }), "index.ts": body });
  const retry = [
    "function fetchRetry(url: string, retries: number, options: RequestInit): Promise<Response> {",
    "  return new Promise((resolve, reject) => {",
    "    fetch(url, options).then((response) => {",
    "      if (retries === 0) return resolve(response);",
    "      fetchRetry(url, retries - 1, options).then(resolve).catch(reject);",
    "    }).catch(reject);",
    "  });",
    "}",
    "export function enqueue(server = 'events.example.test') { return fetchRetry(`https://${server}/v2/enqueue`, 3, { method: 'POST' }); }",
    "",
  ].join("\n");

  it("reads the request the public function sends, with no budget site from the cycle", async () => {
    const model = await readSnippetModel("ts", files(retry));
    expect(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`)).toEqual(["POST /v2/enqueue enqueue"]);
    expect(model.unread).toEqual([]);
    expect(model.abstain).toBeUndefined();
  });
});
