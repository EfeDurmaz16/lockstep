import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { callResolver, resolveCalls, type CallGraph } from "../src/read/eval/callgraph.js";
import type { ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTypeScript } from "../src/read/frontends/ts.js";
import { GO_SINKS } from "../src/read/sinks/go.js";
import { PYTHON_SINKS } from "../src/read/sinks/python.js";
import { TS_SINKS } from "../src/read/sinks/ts.js";
import type { SinkRow } from "../src/read/sinks/types.js";
import { classWith, fn, imp, on, param, program, ret, run, type CallExpr } from "./fixtures/read/eval/build.js";

/** The rule and target the call on `line` of `caller` was bound by, or undefined. */
function bindingAt(graph: CallGraph, caller: string, line: number): { rule: string; target: string } | undefined {
  const call = graph.calls.find((item) => item.caller === caller && item.at.line === line);
  if (!call) return undefined;
  return { rule: call.rule, target: "fn" in call.target ? call.target.fn : `sink:${call.target.sink}` };
}

function resolved(facts: ProgramFacts): CallGraph {
  return resolveCalls(facts, TS_SINKS);
}

describe("resolveCalls rules", () => {
  it("sink-row: binds fetch, an imported axios, and the Stainless runtime; requires the row's import", () => {
    const a = on("src/a.ts");
    const facts = program("ts", {
      fns: [
        fn(a.file, "viaFetch", { body: [run(a.call(a.v("fetch"), [a.lit("/x")], 2))] }),
        fn(a.file, "viaAxios", { body: [run(a.call(a.path("axios.get"), [a.lit("/y")], 4))] }),
      ],
      classes: [classWith(a.file, "Res", [(owner) => fn(a.file, "list", { owner, body: [run(a.call(a.path("this._client.get"), [a.lit("/z")], 6))] })])],
      imports: [imp(a.file, "axios", "axios", "default")],
    });
    const graph = resolved(facts);
    expect(bindingAt(graph, "src/a.ts#viaFetch", 2)).toEqual({ rule: "sink-row", target: "sink:ts/fetch" });
    expect(bindingAt(graph, "src/a.ts#viaAxios", 4)).toEqual({ rule: "sink-row", target: "sink:ts/axios.verb" });
    expect(bindingAt(graph, "src/a.ts#Res.list", 6)).toEqual({ rule: "sink-row", target: "sink:ts/stainless.client" });
    // Without the import the axios row does not apply.
    const bare = program("ts", { fns: [fn(a.file, "viaAxios", { body: [run(a.call(a.path("axios.get"), [a.lit("/y")], 4))] })] });
    expect(bindingAt(resolved(bare), "src/a.ts#viaAxios", 4)).toBeUndefined();
  });

  it("sink-row: a row's method names whole methods in every language, anchored or not", () => {
    const go = on("client.go");
    const goFacts = program("go", {
      fns: [
        fn(go.file, "send", {
          body: [run(go.call(go.path("http.NewRequestWithContext"), [go.v("ctx"), go.lit("GET"), go.lit("/a")], 2)), run(go.call(go.path("http.NewRequest"), [go.lit("GET"), go.lit("/b")], 3)), run(go.call(go.path("http.PostForm"), [go.lit("/c")], 4))],
        }),
      ],
      imports: [imp(go.file, "http", "net/http")],
    });
    const goGraph = resolveCalls(goFacts, GO_SINKS);
    expect(bindingAt(goGraph, "client.go#send", 2)).toEqual({ rule: "sink-row", target: "sink:go/net-http.NewRequestWithContext" });
    expect(bindingAt(goGraph, "client.go#send", 3)).toEqual({ rule: "sink-row", target: "sink:go/net-http.NewRequest" });
    expect(bindingAt(goGraph, "client.go#send", 4)).toEqual({ rule: "sink-row", target: "sink:go/net-http.PostForm" });
    const py = on("client.py");
    const pyFacts = program("python", {
      classes: [
        classWith(py.file, "Client", [
          (owner) => fn(py.file, "list", { owner, body: [run(py.call(py.path("self._get"), [py.lit("/d")], 2)), run(py.call(py.path("self._get_page_items"), [], 3)), run(py.call(py.path("self.__get_proxied__"), [], 4))] }),
        ]),
      ],
    });
    const pyGraph = resolveCalls(pyFacts, PYTHON_SINKS);
    expect(bindingAt(pyGraph, "client.py#Client.list", 2)).toEqual({ rule: "sink-row", target: "sink:py/stainless.get" });
    expect(bindingAt(pyGraph, "client.py#Client.list", 3)?.target ?? "unbound").not.toMatch(/^sink:/);
    expect(bindingAt(pyGraph, "client.py#Client.list", 4)?.target ?? "unbound").not.toMatch(/^sink:/);
    // A row written without anchors still matches a whole name only.
    const loose: SinkRow = { id: "t/client.get", language: "ts", receiver: "^client$", method: "get|post", verb: { const: "GET" }, url: { arg: 0 }, provenance: "manual" };
    const a = on("src/a.ts");
    const tsFacts = program("ts", {
      fns: [fn(a.file, "load", { body: [run(a.call(a.path("client.get"), [a.lit("/e")], 2)), run(a.call(a.path("client.getAll"), [a.lit("/f")], 3)), run(a.call(a.path("client.repost"), [a.lit("/g")], 4))] })],
    });
    const tsGraph = resolveCalls(tsFacts, [loose]);
    expect(bindingAt(tsGraph, "src/a.ts#load", 2)).toEqual({ rule: "sink-row", target: "sink:t/client.get" });
    expect(bindingAt(tsGraph, "src/a.ts#load", 3)?.target ?? "unbound").not.toMatch(/^sink:/);
    expect(bindingAt(tsGraph, "src/a.ts#load", 4)?.target ?? "unbound").not.toMatch(/^sink:/);
  });

  it("sink-row: a fetch the file imports from its own package is that function, not the global", () => {
    const a = on("src/a.ts");
    const own = on("src/core/fetch.ts");
    const facts = program("ts", {
      fns: [fn(own.file, "fetch", { params: ["url"], body: [ret(own.call(own.path("globalThis.fetch"), [param(0, "url")], 2))] }), fn(a.file, "load", { body: [run(a.call(a.v("fetch"), [a.lit("/x")], 3))] })],
      imports: [imp(a.file, "fetch", "./core/fetch")],
    });
    expect(bindingAt(resolved(facts), "src/a.ts#load", 3)).toEqual({ rule: "import", target: "src/core/fetch.ts#fetch" });
  });

  it("self-call: this.x(), a base class's method, super.x(), Python self, a Go receiver name, a receiverless call in Java", () => {
    const a = on("src/a.ts");
    const facts = program("ts", {
      classes: [
        classWith(a.file, "Base", [(owner) => fn(a.file, "request", { owner, params: ["path"] })]),
        classWith(
          a.file,
          "Child",
          [
            (owner) => fn(a.file, "helper", { owner }),
            (owner) => fn(a.file, "run", { owner, body: [run(a.call(a.path("this.helper"), [], 2)), run(a.call(a.path("this.request"), [a.lit("/x")], 3)), run(a.call(a.path("super.request"), [a.lit("/y")], 4))] }),
          ],
          { bases: ["Base"] },
        ),
      ],
    });
    const graph = resolved(facts);
    expect(bindingAt(graph, "src/a.ts#Child.run", 2)).toEqual({ rule: "self-call", target: "src/a.ts#Child.helper" });
    expect(bindingAt(graph, "src/a.ts#Child.run", 3)).toEqual({ rule: "self-call", target: "src/a.ts#Base.request" });
    expect(bindingAt(graph, "src/a.ts#Child.run", 4)).toEqual({ rule: "self-call", target: "src/a.ts#Base.request" });

    const py = on("pkg/client.py");
    const pyFacts = program("python", {
      classes: [classWith(py.file, "Client", [(owner) => fn(py.file, "_get", { owner, params: ["self", "path"] }), (owner) => fn(py.file, "retrieve", { owner, params: ["self"], body: [run(py.call(py.f(param(0, "self"), "_get"), [py.lit("/x")], 5))] })])],
    });
    expect(bindingAt(resolved(pyFacts), "pkg/client.py#Client.retrieve", 5)).toEqual({ rule: "self-call", target: "pkg/client.py#Client._get" });

    const go = on("client.go");
    const goFacts = program("go", {
      classes: [classWith(go.file, "Client", [(owner) => fn(go.file, "do", { owner, selfName: "c" }), (owner) => fn(go.file, "Get", { owner, selfName: "c", body: [run(go.call(go.path("c.do"), [], 7))] })])],
    });
    expect(bindingAt(resolved(goFacts), "client.go#Client.Get", 7)).toEqual({ rule: "self-call", target: "client.go#Client.do" });

    const java = on("Client.java");
    const javaFacts = program("java", { classes: [classWith(java.file, "Client", [(owner) => fn(java.file, "send", { owner }), (owner) => fn(java.file, "list", { owner, body: [run(java.call(java.v("send"), [], 9))] })])] });
    expect(bindingAt(resolved(javaFacts), "Client.java#Client.list", 9)).toEqual({ rule: "self-call", target: "Client.java#Client.send" });
    // In TypeScript a receiverless call inside a class is not a method call.
    const tsFacts = program("ts", { classes: [classWith(a.file, "Client", [(owner) => fn(a.file, "send", { owner }), (owner) => fn(a.file, "list", { owner, body: [run(a.call(a.v("send"), [], 9))] })])] });
    expect(bindingAt(resolved(tsFacts), "src/a.ts#Client.list", 9)).toBeUndefined();
  });

  it("same-class: a static call on the enclosing class by name, static or cls", () => {
    const a = on("src/a.ts");
    const facts = program("ts", {
      classes: [
        classWith(a.file, "Paths", [
          (owner) => fn(a.file, "build", { owner, isStatic: true }),
          (owner) => fn(a.file, "use", { owner, body: [run(a.call(a.path("Paths.build"), [], 2)), run(a.call(a.path("static.build"), [], 3))] }),
        ]),
      ],
    });
    const graph = resolved(facts);
    expect(bindingAt(graph, "src/a.ts#Paths.use", 2)).toEqual({ rule: "same-class", target: "src/a.ts#Paths.build" });
    expect(bindingAt(graph, "src/a.ts#Paths.use", 3)).toEqual({ rule: "same-class", target: "src/a.ts#Paths.build" });
  });

  it("field-ctor and field-declared-type: this.f.x() through the field's constructor or its declared type", () => {
    const a = on("src/a.ts");
    const t = on("src/transport.ts");
    const facts = program("ts", {
      classes: [
        classWith(t.file, "Transport", [(owner) => fn(t.file, "send", { owner, params: ["path"] })]),
        classWith(
          a.file,
          "Api",
          [(owner) => fn(a.file, "go", { owner, body: [run(a.call(a.path("this.built.send"), [a.lit("/x")], 2)), run(a.call(a.path("this.typed.send"), [a.lit("/y")], 3)), run(a.call(a.path("this.inner.http.send"), [a.lit("/z")], 4))] })],
          { fields: [{ name: "built", value: a.neu("Transport", [], 1) }, { name: "typed", type: "Transport | undefined" }, { name: "inner", value: a.neu("Holder", [], 1) }] },
        ),
        classWith(a.file, "Holder", [], { fields: [{ name: "http", type: "Transport" }] }),
      ],
      imports: [imp(a.file, "Transport", "./transport.js")],
    });
    const graph = resolved(facts);
    expect(bindingAt(graph, "src/a.ts#Api.go", 2)).toEqual({ rule: "field-ctor", target: "src/transport.ts#Transport.send" });
    expect(bindingAt(graph, "src/a.ts#Api.go", 3)).toEqual({ rule: "field-declared-type", target: "src/transport.ts#Transport.send" });
    expect(bindingAt(graph, "src/a.ts#Api.go", 4)).toEqual({ rule: "field-declared-type", target: "src/transport.ts#Transport.send" });
  });

  it("import: a named import, a namespace member, a module function of the same file, a re-export, a Python relative module", () => {
    const a = on("src/a.ts");
    const util = on("src/util/paths.ts");
    const index = on("src/util/index.ts");
    const facts = program("ts", {
      fns: [
        fn(util.file, "itemPath", { params: ["id"] }),
        fn(a.file, "local", {}),
        fn(a.file, "go", {
          body: [run(a.call(a.v("itemPath"), [a.lit("1")], 2)), run(a.call(a.path("paths.itemPath"), [a.lit("2")], 3)), run(a.call(a.v("local"), [], 4)), run(a.call(a.v("viaIndex"), [], 5))],
        }),
      ],
      imports: [
        imp(a.file, "itemPath", "./util/paths.js"),
        imp(a.file, "paths", "./util/paths", "*"),
        imp(a.file, "viaIndex", "./util", "itemPath"),
        imp(index.file, "itemPath", "./paths"),
      ],
    });
    const graph = resolved(facts);
    for (const line of [2, 3, 5]) expect(bindingAt(graph, "src/a.ts#go", line)).toEqual({ rule: "import", target: "src/util/paths.ts#itemPath" });
    expect(bindingAt(graph, "src/a.ts#go", 4)).toEqual({ rule: "import", target: "src/a.ts#local" });

    const py = on("pkg/resources/users.py");
    const helpers = on("pkg/_helpers.py");
    const pyFacts = program("python", { fns: [fn(helpers.file, "build_path", {}), fn(py.file, "get", { body: [run(py.call(py.v("build_path"), [], 3))] })], imports: [imp(py.file, "build_path", ".._helpers")] });
    expect(bindingAt(resolved(pyFacts), "pkg/resources/users.py#get", 3)).toEqual({ rule: "import", target: "pkg/_helpers.py#build_path" });
  });

  it("unique-receiverless: a name defined once binds; twice, or bound to a library, does not", () => {
    const a = on("src/a.ts");
    const b = on("src/b.ts");
    const c = on("src/c.ts");
    const facts = program("ts", {
      fns: [fn(b.file, "once", {}), fn(b.file, "twice", {}), fn(c.file, "twice", {}), fn(a.file, "go", { body: [run(a.call(a.v("once"), [], 2)), run(a.call(a.v("twice"), [], 3)), run(a.call(a.v("lodashOnce"), [], 4))] })],
      imports: [imp(a.file, "lodashOnce", "lodash", "once")],
    });
    const graph = resolved(facts);
    expect(bindingAt(graph, "src/a.ts#go", 2)).toEqual({ rule: "unique-receiverless", target: "src/b.ts#once" });
    expect(bindingAt(graph, "src/a.ts#go", 3)).toBeUndefined();
    expect(bindingAt(graph, "src/a.ts#go", 4)).toBeUndefined();
  });

  it("never binds a call with a receiver by unique name, and lists only unbound calls that look like a transport", () => {
    const a = on("src/a.ts");
    const facts = program("ts", {
      classes: [classWith(a.file, "Http", [(owner) => fn(a.file, "remove", { owner, params: ["path"] })])],
      fns: [
        fn(a.file, "go", {
          params: ["options", "cache"],
          body: [
            run(a.call(a.f(param(0, "options"), "remove"), [a.lit("inbound")], 2)),
            run(a.call(a.f(param(1, "cache"), "get"), [a.lit("k")], 3)),
            run(a.call(a.path("this.httpClient.post"), [a.lit("/x")], 4)),
            run(a.call(a.v("makeRequest"), [a.lit("/y")], 5)),
            run(a.call(a.path("JSON.stringify"), [a.lit("{}")], 6)),
            run(a.call(a.v("buildRequestOptions"), [], 7)),
          ],
        }),
      ],
    });
    const graph = resolved(facts);
    expect(graph.calls.filter((call) => call.caller === "src/a.ts#go")).toEqual([]);
    expect(graph.unresolved.map((item) => item.at.line)).toEqual([4, 5]);
    expect(graph.unresolved[0]!.text).toBe('this.httpClient.post("/x")');
  });

  it("the first rule that binds wins: a sink row over the package's own client method", () => {
    const a = on("src/resources/users.ts");
    const core = on("src/core.ts");
    const facts = program("ts", {
      classes: [
        classWith(core.file, "APIClient", [(owner) => fn(core.file, "get", { owner, params: ["path"] })]),
        classWith(a.file, "Users", [(owner) => fn(a.file, "list", { owner, body: [run(a.call(a.path("this._client.get"), [a.lit("/users")], 2))] })], { fields: [{ name: "_client", type: "APIClient" }] }),
      ],
      imports: [imp(a.file, "APIClient", "../core")],
    });
    expect(bindingAt(resolved(facts), "src/resources/users.ts#Users.list", 2)).toEqual({ rule: "sink-row", target: "sink:ts/stainless.client" });
    // The resolver the summaries use agrees call for call.
    const resolve = callResolver(facts, TS_SINKS);
    const list = facts.fns.find((item) => item.name === "list")!;
    expect(resolve(list, list.calls[0]!.expr as CallExpr)?.rule).toBe("sink-row");
  });
});

describe("components", () => {
  it("orders strongly connected components bottom-up and keeps a cycle together", () => {
    const a = on("src/a.ts");
    const call = (name: string, line: number) => run(a.call(a.v(name), [], line));
    const facts = program("ts", {
      fns: [fn(a.file, "top", { body: [call("mid", 2)] }), fn(a.file, "mid", { body: [call("loop", 3), call("leaf", 4)] }), fn(a.file, "loop", { body: [call("mid", 5)] }), fn(a.file, "leaf", {}), fn(a.file, "alone", {})],
    });
    const { sccs } = resolved(facts);
    const position = (id: string) => sccs.findIndex((component) => component.includes(`src/a.ts#${id}`));
    expect(sccs.find((component) => component.length > 1)).toEqual(["src/a.ts#mid", "src/a.ts#loop"]);
    expect(position("leaf")).toBeLessThan(position("mid"));
    expect(position("mid")).toBeLessThan(position("top"));
    expect(sccs.flat().sort()).toEqual(facts.fns.map((item) => item.id).sort());
  });

  it("walks a 20,000-function chain without a stack overflow", () => {
    const a = on("src/chain.ts");
    const fns = Array.from({ length: 20_000 }, (_, at) => fn(a.file, `f${at}`, { body: at + 1 < 20_000 ? [run(a.call(a.v(`f${at + 1}`), [], at + 2))] : [] }));
    const { sccs, calls } = resolved(program("ts", { fns }));
    expect(calls).toHaveLength(19_999);
    expect(sccs).toHaveLength(20_000);
    expect(sccs[0]).toEqual(["src/chain.ts#f19999"]);
    expect(sccs.at(-1)).toEqual(["src/chain.ts#f0"]);
  });
});

describe("rules added for TypeScript sources (lowered by the TypeScript frontend)", () => {
  const lowered = (files: Record<string, string>): ProgramFacts => {
    const dir = mkdtempSync(join(tmpdir(), "callgraph-"));
    try {
      for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), text);
      }
      return lowerTypeScript(listSourceFiles(dir).files, "ts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const rulesOf = (graph: CallGraph, caller: string): string[] => graph.calls.filter((call) => call.caller.endsWith(`#${caller}`)).map((call) => `${call.rule} ${"fn" in call.target ? call.target.fn.split("#")[1] : `sink:${call.target.sink}`}`);

  it("param-declared-type, local-ctor and ctor-arg: a typed parameter, a local built with new, a field set from a constructor parameter", () => {
    const facts = lowered({
      "core.ts": "export class Core { send(path: string) { return fetch(path); } }",
      "api.ts": [
        'import { Core } from "./core";',
        "export function viaParam(client: Core) { return client.send('/a'); }",
        "export function viaLocal() { const core = new Core(); return core.send('/b'); }",
        "class Base { constructor(protected http) {} }",
        "class Users extends Base { list() { return this.http.send('/users'); } }",
        "class Teams { constructor(http) { this.http = http; } list() { return this.http.send('/teams'); } }",
        "export class Client { constructor() { const core = new Core(); this.users = new Users(core); this.teams = new Teams(core); } }",
      ].join("\n"),
    });
    const graph = resolved(facts);
    expect(rulesOf(graph, "viaParam")).toEqual(["param-declared-type Core.send"]);
    expect(rulesOf(graph, "viaLocal")).toEqual(["local-ctor Core.send"]);
    expect(rulesOf(graph, "Users.list")).toEqual(["ctor-arg Core.send"]);
    expect(rulesOf(graph, "Teams.list")).toEqual(["ctor-arg Core.send"]);
  });

  it("ctor-arg: two new sites that pass different classes bind nothing", () => {
    const facts = lowered({
      "x.ts": [
        "class A { send(p) { return fetch(p); } }",
        "class B { send(p) { return fetch(p); } }",
        "class Res { constructor(http) { this.http = http; } go() { return this.http.send('/x'); } }",
        "export function one() { return new Res(new A()); }",
        "export function two() { return new Res(new B()); }",
      ].join("\n"),
    });
    expect(rulesOf(resolved(facts), "Res.go")).toEqual([]);
  });

  it("self-call to an abstract method the one subclass defines; a callback edge to a lambda handed to a call", () => {
    const facts = lowered({
      "x.ts": [
        "abstract class Base { constructor() { this.init(); } abstract init(): void; }",
        "class Impl extends Base { init() { return fetch('/init'); } }",
        "export function run(items: string[]) { return items.map((item) => fetch(item)); }",
      ].join("\n"),
    });
    const graph = resolved(facts);
    expect(rulesOf(graph, "Base.constructor")).toEqual(["self-call Impl.init"]);
    expect(rulesOf(graph, "run")).toEqual([expect.stringMatching(/^callback run\.<lambda@3>$/)]);
  });

  it("binds a namespace member a module hands on through export * and a namespace-qualified class", () => {
    const facts = lowered({
      "core/fetcher.ts": "export function fetcher(args) { return fetch(args.url, { method: args.method }); }",
      "core/index.ts": 'export * from "./fetcher";\nexport { Users as UsersClient } from "./users";',
      "core/users.ts": "export class Users { list() { return fetch('/users'); } }",
      "client.ts": 'import * as core from "./core";\nexport class Client { users = new core.UsersClient(); get() { return core.fetcher({ url: "/x", method: "GET" }); } all() { return this.users.list(); } }',
    });
    const graph = resolved(facts);
    expect(rulesOf(graph, "Client.get")).toEqual(["import fetcher"]);
    expect(rulesOf(graph, "Client.all")).toEqual(["field-ctor Users.list"]);
  });
});
