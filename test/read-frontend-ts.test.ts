// The TypeScript frontend (src/read/frontends/ts.ts): the idioms of design step 4a.1 lowered to
// ProgramFacts. Fixtures are synthetic look-alikes under test/fixtures/read/ts; each test reads the
// lowered facts through `render`, a compact text form of an Expr, so an expectation reads like code.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Expr, FnIR, ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles, type SourceFile } from "../src/read/files.js";
import { jsFrontend, lowerTypeScript, MAX_EXPR_DEPTH, tsFrontend } from "../src/read/frontends/ts.js";
import { judgedRequests } from "../src/read/model.js";
import { readSnippetModel } from "./helpers/read.js";

const FIXTURES = resolve("test/fixtures/read/ts");
const cache = new Map<string, ProgramFacts>();

function load(name: string, language: "ts" | "js" = "ts"): ProgramFacts {
  const key = `${name}:${language}`;
  if (!cache.has(key)) cache.set(key, lowerTypeScript(listSourceFiles(join(FIXTURES, name)).files, language));
  return cache.get(key)!;
}

function fn(facts: ProgramFacts, id: string): FnIR {
  const found = facts.fns.find((item) => item.id === id);
  if (!found) throw new Error(`no function ${id}; have ${facts.fns.map((item) => item.id).join(", ")}`);
  return found;
}

/** An Expr as short text: params are @name, a lambda is fn:<name>, an unknown part is ?. */
function render(expr: Expr, facts?: ProgramFacts): string {
  const args = (list: Array<{ value: Expr; spread?: boolean }>): string => list.map((arg) => `${arg.spread ? "..." : ""}${render(arg.value, facts)}`).join(", ");
  switch (expr.k) {
    case "lit":
      return JSON.stringify(expr.v);
    case "num":
      return String(expr.v);
    case "bool":
      return String(expr.v);
    case "null":
      return "null";
    case "concat":
      return expr.parts.map((part) => render(part, facts)).join(" + ");
    case "fmt":
      return `fmt(${render(expr.template, facts)}; ${args(expr.args)})`;
    case "var":
      return expr.name;
    case "param":
      return `@${expr.name}`;
    case "field":
      return `${render(expr.obj, facts)}.${expr.name}`;
    case "call":
      return `${render(expr.callee, facts)}(${args(expr.args)})`;
    case "new":
      return `new ${expr.type}(${args(expr.args)})`;
    case "cond":
      return `(${expr.branches.map((branch) => render(branch, facts)).join(" | ")})`;
    case "obj":
      return `{${[...expr.entries.map((entry) => `${entry.key}: ${render(entry.value, facts)}`), ...expr.spreads.map((spread) => `...${render(spread, facts)}`)].join(", ")}}`;
    case "arr":
      return `[${expr.items.map((item) => render(item, facts)).join(", ")}]`;
    case "loopJoin":
      return `loopJoin(${render(expr.seed, facts)}, ${render(expr.each, facts)}, ${render(expr.over, facts)}, ${JSON.stringify(expr.sep)})`;
    case "lambda":
      return `fn:${facts?.fns.find((item) => item.id === expr.fn)?.name ?? expr.fn}`;
    case "unknown":
      return "?";
  }
}

function calls(facts: ProgramFacts, id: string): string[] {
  return fn(facts, id).calls.map((call) => render(call.expr, facts));
}

function assigns(facts: ProgramFacts, id: string): string[] {
  return fn(facts, id).assigns.map((assign) => `${assign.target} ${assign.append ? "+=" : "="} ${render(assign.value, facts)}${assign.branch !== undefined ? ` [${assign.branch}]` : ""}`);
}

describe("TypeScript frontend: idioms of step 4a.1", () => {
  it("lowers enum verbs: a TS enum, an auto-numbered enum and a frozen object", () => {
    const facts = load("idioms");
    const enums = Object.fromEntries(facts.enums.map((item) => [item.id, item.members]));
    expect(enums["src/verbs.ts#HttpMethod"]).toEqual({ GET: "GET", POST: "POST", DELETE: "DELETE" });
    expect(enums["src/verbs.ts#Retry"]).toEqual({ Never: 0, Once: 1, Twice: 5, More: 6 });
    expect(enums["src/verbs.ts#Verbs"]).toEqual({ Get: "GET", Put: "PUT" });
    expect(calls(facts, "src/client.ts#Client.getDomain")).toEqual(['this.request(HttpMethod.GET, "/domains/" + @id)']);
  });

  it("lowers a verb in an options callback that returns an object literal", () => {
    const facts = load("idioms");
    // CursorPage<FileObject> is an instantiation expression: the value is the class.
    expect(calls(facts, "src/client.ts#Client.list")).toEqual(['this.getAPIList("/files", CursorPage, fn:<lambda@41>)']);
    const lambda = fn(facts, "src/client.ts#Client.list.<lambda@41>");
    expect(lambda.owner).toBe("Client");
    expect(lambda.visibility).toBe("private");
    expect(lambda.params.map((param) => param.name)).toEqual(["opts"]);
    // `query` is the enclosing method's parameter: inside the lambda it is a free variable.
    expect(lambda.returns.map((value) => render(value, facts))).toEqual(['{query: query, method: "post", ...@opts}']);
  });

  it("lowers a helper imported from another module and binds the import to its file", () => {
    const facts = load("idioms");
    expect(facts.imports).toContainEqual({ file: "src/client.ts", local: "createEmbedding", from: "src/helpers.ts", imported: "createEmbedding" });
    expect(calls(facts, "src/client.ts#Client.embed")).toEqual(["createEmbedding(this, {input: @input})"]);
    const helper = fn(facts, "src/helpers.ts#createEmbedding");
    expect(helper).toMatchObject({ visibility: "public", isAsync: true });
    expect(helper.owner).toBeUndefined();
    expect(calls(facts, "src/helpers.ts#createEmbedding")).toEqual(['@client.request("POST", "/embeddings", @params)']);
  });

  it("lowers a wrapper that adds a prefix from a class constant, with a default parameter verb", () => {
    const facts = load("idioms");
    const request = fn(facts, "src/client.ts#Client.request");
    expect(request.params.map((param) => `${param.name}${param.default ? ` = ${render(param.default)}` : ""}`)).toEqual(["verb", "path", "body", 'method = "GET"']);
    expect(calls(facts, "src/client.ts#Client.request")).toEqual(['this.transport.send((@verb | @method), "/" + Client.API_VERSION + @path, @body)']);
    const client = facts.classes.find((cls) => cls.id === "src/client.ts#Client")!;
    expect(render(client.constants.API_VERSION!)).toBe('"v2"');
  });

  it("lowers a base URL field set in the constructor and read in a template string", () => {
    const facts = load("idioms");
    expect(assigns(facts, "src/client.ts#Client.constructor")).toEqual([
      "this.retries = 2",
      'this.baseUrl = (@options.baseUrl | "https://api.example.test")',
      "this.emails = new Emails(this)",
    ]);
    expect(calls(facts, "src/client.ts#Client.health")).toEqual(['fetch(this.baseUrl + "/health", {method: "GET"})']);
  });

  it("lowers a variadic path helper and a spread argument", () => {
    const facts = load("idioms");
    const joinPath = fn(facts, "src/helpers.ts#joinPath");
    expect(joinPath.params).toEqual([{ name: "parts", index: 0, variadic: true, keyword: false, type: "string[]" }]);
    expect(joinPath.returns.map((value) => render(value))).toEqual(['"/" + @parts.join("/")']);
    expect(calls(facts, "src/client.ts#Client.folder")).toEqual(['joinPath("folders", @id, ...@rest)', 'this.request("GET", joinPath("folders", @id, ...@rest))']);
    expect(fn(facts, "src/client.ts#Client.folder").params[1]).toMatchObject({ name: "rest", variadic: true });
  });

  it("lowers a recursive helper: the self call is recorded once and lowering ends", () => {
    const facts = load("idioms");
    expect(calls(facts, "src/helpers.ts#nested")).toEqual(["nested(?)"]);
    expect(fn(facts, "src/helpers.ts#nested").returns.map((value) => render(value))).toEqual(["nested(?)", '"/root"']);
  });

  it("reads a reassigned parameter as a local and a destructured parameter as field reads", () => {
    const facts = load("idioms");
    const move = fn(facts, "src/client.ts#Client.move");
    expect(move.params.map((param) => param.name)).toEqual(["$0", "path"]);
    expect(assigns(facts, "src/client.ts#Client.move")).toEqual(["from = @$0.from", 'to = (@$0.to | "/archive")', 'path = "/moves" + path']);
    expect(calls(facts, "src/client.ts#Client.move")).toEqual(["this.request(HttpMethod.POST, path, {from: from, to: to})"]);
  });

  it("gives each arm of a conditional a branch and fills the arms that leave a target alone", () => {
    const facts = load("idioms");
    // Exhaustive if/else-if/else: three arms, nothing synthetic.
    expect(assigns(facts, "src/helpers.ts#pick")).toEqual(['path = "/a" [1]', 'path = "/b" [2]', 'path = "/c" [3]']);
    // An if with no else: the missing arm keeps the old value.
    expect(assigns(facts, "src/helpers.ts#maybe")).toEqual(['path = "/contacts"', 'path = "/segments/" + @id + "/contacts" [1]', "path = path [2]"]);
    // A switch: an empty case falls into the next one, no default means one more arm.
    expect(assigns(facts, "src/helpers.ts#byVerb")).toEqual(['url = "/x"', 'url = "/read" [1]', 'url = "/write" [2]', "url = url [3]", "parts = []", 'parts += "/v1"', "parts += url"]);
    // A field of a parameter the function never reassigns keeps reading the parameter.
    expect(assigns(facts, "src/helpers.ts#withMethod")).toEqual(['options.method = "POST" [1]', "options.method = @options.method [2]"]);
  });

  it("turns an append inside a for-of loop into a loop join, and binds the loop variable to each element", () => {
    const facts = load("idioms");
    expect(assigns(facts, "src/helpers.ts#segments")).toEqual(['path = "/items"', "id = @ids.[]", 'path = loopJoin(path, id, @ids, "/")']);
  });

  it("lowers classes: constructor fields, parameter properties, initializers, getters, statics, decorators, visibility", () => {
    const facts = load("idioms");
    const client = facts.classes.find((cls) => cls.id === "src/client.ts#Client")!;
    expect(client.exported).toBe(true);
    expect(client.fields.map((field) => `${field.name}${field.type ? `: ${field.type}` : ""}${field.value ? ` = ${render(field.value)}` : ""}`)).toEqual([
      "emails: Emails = new Emails(this)",
      "transport: Transport",
      'baseUrl: string = (@options.baseUrl | "https://api.example.test")',
      "retries = 2",
    ]);
    expect(client.getters.map((getter) => `${getter.name} -> ${getter.returns.map((value) => render(value)).join(", ")}`)).toEqual(["audiences -> new Audiences(this)"]);
    const methods = client.methods.map((id) => fn(facts, id));
    expect(methods.map((method) => `${method.name}${method.isStatic ? " static" : ""} ${method.visibility}`)).toEqual([
      "constructor public",
      "audiences public",
      "getDomain public",
      "request public",
      "health public",
      "list public",
      "embed public",
      "folder public",
      "move public",
      "build static private",
      "#secret private",
    ]);
    expect(fn(facts, "src/client.ts#Client.build").returns.map((value) => render(value))).toEqual(['"/static/" + @name']);

    const emails = facts.classes.find((cls) => cls.id === "src/resources/emails.ts#Emails")!;
    expect(emails.fields).toEqual([{ name: "client", type: "Client", value: { k: "param", index: 0, name: "client" } }]);
    const send = fn(facts, "src/resources/emails.ts#Emails.send");
    expect(send.annotations.map((annotation) => `${annotation.name}(${annotation.args.map((arg) => render(arg.value)).join(", ")})`)).toEqual(['Deprecated("use sendBatch")']);
    const batch = fn(facts, "src/resources/emails.ts#Emails.sendBatch");
    expect(batch).toMatchObject({ owner: "Emails", isAsync: true, visibility: "public" });
    expect(batch.returns.map((value) => render(value))).toEqual(['this.client.request("POST", "/emails/batch", @payloads)']);
  });

  it("reads the entry's exports through named, default, star and namespace re-exports", () => {
    const facts = load("idioms");
    expect(facts.entry.names).toEqual({
      Client: "src/client.ts#Client",
      default: "src/client.ts#Client",
      HttpMethod: "src/verbs.ts#HttpMethod",
      Verbs: "src/verbs.ts#Verbs",
      byVerb: "src/helpers.ts#byVerb",
      createEmbedding: "src/helpers.ts#createEmbedding",
      joinPath: "src/helpers.ts#joinPath",
      maybe: "src/helpers.ts#maybe",
      nested: "src/helpers.ts#nested",
      pick: "src/helpers.ts#pick",
      segments: "src/helpers.ts#segments",
      withMethod: "src/helpers.ts#withMethod",
      resources: "src/resources/emails.ts#*",
    });
    expect(facts.entry.reexports).toEqual(["src/helpers.ts"]);
    // A function no export reaches stays private; a type-only import is recorded, an unresolved one kept as written.
    expect(fn(facts, "src/helpers.ts#internalOnly").visibility).toBe("private");
    expect(facts.imports).toContainEqual({ file: "src/resources/emails.ts", local: "Client", from: "src/client.ts", imported: "Client" });
    expect(facts.imports).toContainEqual({ file: "src/client.ts", local: "Transport", from: "./transport.js", imported: "Transport" });
    expect(facts.errors).toEqual([]);
  });
});

describe("TypeScript frontend: JavaScript module shapes", () => {
  it("lowers CommonJS: require, an ES5 class with prototype methods, module.exports", () => {
    const facts = load("cjs", "js");
    expect(facts.language).toBe("js");
    expect(facts.imports).toEqual([
      { file: "lib/index.js", local: "axios", from: "axios", imported: "*" },
      { file: "lib/index.js", local: "joinPath", from: "lib/paths.js", imported: "joinPath" },
      { file: "lib/index.js", local: "util", from: "lib/paths.js", imported: "util" },
    ]);
    const client = facts.classes.find((cls) => cls.name === "Client")!;
    expect(client).toMatchObject({ id: "lib/index.js#Client", exported: true });
    expect(client.methods).toEqual(["lib/index.js#Client.constructor", "lib/index.js#Client.listItems", "lib/index.js#Client.deleteItem", "lib/index.js#Client._sign"]);
    expect(client.fields.map((field) => `${field.name} = ${render(field.value!)}`)).toEqual(["apiKey = @apiKey", "http = axios.create({baseURL: (@options.host | BASE)})"]);
    expect(fn(facts, "lib/index.js#Client._sign").visibility).toBe("private");
    expect(calls(facts, "lib/index.js#Client.listItems")).toEqual(['joinPath("items")', 'this.http.get(joinPath("items"), {params: {page: @page}})']);
    expect(calls(facts, "lib/index.js#Client.deleteItem")).toEqual(['axios.delete(BASE + "/items/" + @id)']);
    expect(render(facts.constants["lib/index.js#BASE"]!)).toBe('"https://api.example.test/v1"');
    expect(facts.entry.names).toEqual({ Client: "lib/index.js#Client", default: "lib/index.js#Client" });
    expect(fn(facts, "lib/paths.js#joinPath")).toMatchObject({ visibility: "public", params: [{ name: "parts", variadic: true }] });
    expect(fn(facts, "lib/paths.js#util.sign")).toMatchObject({ owner: "util", visibility: "public" });
  });

  it("lowers what tsc emits: defineProperty re-exports, export star, __awaiter and (0, f)(x)", () => {
    const facts = load("compiled", "js");
    expect(facts.entry).toEqual({
      names: { Acme: "build/index.js#Acme", DEFAULT_TIMEOUT: "build/types.js#DEFAULT_TIMEOUT", Emails: "build/emails.js#Emails", Lazy: "build/lazy.js#Lazy" },
      reexports: ["build/types.js"],
      lazy: { Lazy: "build/lazy.js" },
    });
    // The helpers tsc prepends are not SDK functions.
    expect(facts.fns.map((item) => item.id).filter((id) => id.includes("lambda"))).toEqual([]);
    const fetchRequest = fn(facts, "build/index.js#Acme.fetchRequest");
    expect(fetchRequest.isAsync).toBe(true);
    expect(calls(facts, "build/index.js#Acme.fetchRequest")).toEqual(["paths_1.withBase(@path)", "fetch(url, @options)", "response.json()"]);
    expect(facts.classes.find((cls) => cls.name === "Acme")!.fields.map((field) => `${field.name} = ${render(field.value!)}`)).toEqual(["key = @key", "emails = new emails_1.Emails(this)"]);
    expect(facts.imports).toContainEqual({ file: "build/index.js", local: "emails_1", from: "build/emails.js", imported: "*" });
    expect(fn(facts, "build/paths.js#withBase").returns.map((value) => render(value))).toEqual(["BASE_URL + @path"]);
  });

  it("puts a syntax error in errors and still lowers the other files", () => {
    const facts = load("broken", "js");
    expect(facts.errors.length).toBeGreaterThan(0);
    expect(facts.errors.every((error) => error.file === "bad.js" && error.line > 0 && error.reason.length > 0)).toBe(true);
    expect(facts.errors[0]!.line).toBe(4);
    expect(calls(facts, "good.js#ping")).toEqual(['@client.get("/ping")']);
    expect(facts.files).toEqual(["bad.js", "good.js"]);
  });
});

describe("TypeScript frontend: robustness", () => {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ts-frontend-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (rel: string, text: string): SourceFile => {
    writeFileSync(join(dir, rel), text);
    return { path: join(dir, rel), rel, language: rel.endsWith(".ts") ? "ts" : "js", bytes: text.length, built: false, generatedHeader: false };
  };

  // The entry's names are resolved one by one through its `export *` files. A star that cannot export the
  // name is no longer walked; what a name resolves to must not move: the last star that exports it wins, a
  // renamed re-export is followed, and a name only a deep star has is still found.
  it("resolves an entry's names through hundreds of starred files to the same declarations", () => {
    const sub = mkdtempSync(join(tmpdir(), "lockstep-ts-stars-"));
    try {
      const write = (rel: string, text: string): SourceFile => {
        writeFileSync(join(sub, rel), text);
        return { path: join(sub, rel), rel, language: "ts", bytes: text.length, built: false, generatedHeader: false };
      };
      const models = Array.from({ length: 300 }, (_, at) => write(`model${at}.ts`, `export class Model${at} {}\n${at % 100 === 0 ? "export class Shared {}\n" : ""}`));
      const files = [
        write("index.ts", `${models.map((_, at) => `export * from "./model${at}";`).join("\n")}\nexport * from "./deep";\nexport { Renamed as Alias } from "./deep";\n`),
        ...models,
        write("deep.ts", 'export * from "./deeper";\n'),
        write("deeper.ts", "export class Renamed {}\nexport class Buried {}\n"),
      ];
      const names = lowerTypeScript(files).entry.names;
      expect(Object.keys(names)).toHaveLength(304);
      expect(names.Model0).toBe("model0.ts#Model0");
      expect(names.Model299).toBe("model299.ts#Model299");
      // model0, model100 and model200 all export Shared: stars are walked last first.
      expect(names.Shared).toBe("model200.ts#Shared");
      expect(names.Alias).toBe("deeper.ts#Renamed");
      expect(names.Buried).toBe("deeper.ts#Buried");
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it("lowers a 20,000-term concatenation and a 1,000-arm else-if chain without a stack overflow", () => {
    const terms = Array.from({ length: 20_000 }, (_, index) => `"/s${index}"`).join(" + ");
    const arms = Array.from({ length: 1_000 }, (_, index) => `if (k === ${index}) { path = "/p${index}"; }`).join(" else ");
    const facts = lowerTypeScript([file("deep.ts", `export function long() { return client.get(${terms}); }\nexport function chain(k) { let path; ${arms}\n return client.get(path); }\n`)]);
    const sent = fn(facts, "deep.ts#long").calls[0]!.expr;
    const first = sent.k === "call" ? sent.args[0]!.value : undefined;
    expect(first?.k === "lit" && first.v.startsWith("/s0/s1/s2") && first.v.endsWith("/s19999")).toBe(true);
    const chain = fn(facts, "deep.ts#chain");
    // 1,000 arms plus the arm with no else; the last one carries the synthetic path = path.
    expect(new Set(chain.assigns.map((assign) => assign.branch)).size).toBe(1_001);
    expect(chain.calls).toHaveLength(1);
  });

  it("puts a file the parser itself cannot read in errors and lowers the rest", () => {
    // The TypeScript parser recurses into each else; 50,000 of them exhaust its stack on any Node.
    const arms = Array.from({ length: 50_000 }, (_, index) => `if (k === ${index}) x = ${index};`).join(" else ");
    const facts = lowerTypeScript([file("huge.ts", `function f(k) { let x; ${arms} }\n`), file("fine.ts", "export function fine() { return fetch('/fine'); }\n")]);
    expect(facts.files).toEqual(["fine.ts"]);
    expect(facts.errors).toHaveLength(1);
    expect(facts.errors[0]).toMatchObject({ file: "huge.ts", line: 0 });
    expect(facts.errors[0]!.reason).toMatch(/^not parsed: /);
    expect(calls(facts, "fine.ts#fine")).toEqual(['fetch("/fine")']);
  });

  it("turns expressions nested past the depth cap into unknown parts instead of recursing", () => {
    const depth = MAX_EXPR_DEPTH + 50;
    const nested = `${"[".repeat(depth)}"/x"${"]".repeat(depth)}`;
    const facts = lowerTypeScript([file("nested.ts", `export const deep = ${nested};\n`)]);
    let value: Expr | undefined = facts.constants["nested.ts#deep"];
    let levels = 0;
    while (value?.k === "arr") {
      value = value.items[0];
      levels += 1;
    }
    expect(levels).toBe(MAX_EXPR_DEPTH + 1);
    expect(value?.k).toBe("unknown");
    expect(facts.errors).toEqual([]);
  });

  it("ignores files that are not TypeScript or JavaScript, and declarations", async () => {
    const facts = await tsFrontend.lower([file("a.ts", "export function a() { return 1; }\n"), file("types.d.ts", "export declare function b(): void;\n"), { ...file("c.py", "def c(): pass\n"), language: "python" }]);
    expect(facts.files).toEqual(["a.ts"]);
    expect(tsFrontend.language).toBe("ts");
    expect(jsFrontend.language).toBe("js");
    expect((await jsFrontend.lower([file("d.mjs", "export const d = () => fetch('/d');\n")])).fns.map((item) => item.id)).toEqual(["d.mjs#d"]);
  });

  it("names an unreadable file in errors instead of throwing", () => {
    const facts = lowerTypeScript([{ path: join(dir, "missing.ts"), rel: "missing.ts", language: "ts", bytes: 0, built: false, generatedHeader: false }]);
    expect(facts.files).toEqual([]);
    expect(facts.errors).toHaveLength(1);
    expect(facts.errors[0]).toMatchObject({ file: "missing.ts", line: 0 });
    expect(facts.errors[0]!.reason).toMatch(/^unreadable/);
  });
});

describe("TypeScript frontend: lowerings the evaluator reads (stage g2)", () => {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-ts-g2-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const lower = (text: string, rel = "x.ts"): ProgramFacts => {
    writeFileSync(join(dir, rel), text);
    return lowerTypeScript([{ path: join(dir, rel), rel, language: "ts", bytes: text.length, built: false, generatedHeader: false }]);
  };

  it("lowers a regular expression literal as new RegExp(source, flags) without recording a call", () => {
    const facts = lower("export function f(base: string) { return base.replace(/\\/$/g, ''); }");
    const sent = fn(facts, "x.ts#f").returns[0]!;
    expect(render(sent)).toBe('@base.replace(new RegExp("\\\\/$", "g"), "")');
    expect(calls(facts, "x.ts#f")).toEqual(['@base.replace(new RegExp("\\\\/$", "g"), "")']);
  });

  it("keeps a ternary's test and the operator of || and ??, and marks a destructuring default nullish", () => {
    const facts = lower("export function f(o, { method = 'get' } = {}) { const a = o.m ? o.m : 'GET'; const b = o.x || 'X'; const c = o.y ?? 'Y'; return [a, b, c, method]; }");
    const values = fn(facts, "x.ts#f").assigns.map((assign) => assign.value);
    const kinds = values.filter((value): value is Extract<Expr, { k: "cond" }> => value.k === "cond").map((value) => `${value.test ? `test ${render(value.test)}` : value.short}`);
    expect(kinds).toEqual(["nullish", "test @o.m", "or", "nullish"]);
  });

  it("numbers calls and assignments in the order they run, so one line is read in order", () => {
    const facts = lower("export function f(q) { const url = q ? `/a?${q}` : '/a'; return send(url); }");
    const target = fn(facts, "x.ts#f");
    const events = [...target.calls.map((call) => ({ seq: call.seq!, what: "call" })), ...target.assigns.map((assign) => ({ seq: assign.seq!, what: `assign ${assign.target}` }))].sort((a, b) => a.seq - b.seq);
    expect(events.map((event) => event.what)).toEqual(["assign url", "call"]);
  });

  it("records re-exports as ImportIRs the program index follows: export { a as b } from, export * from, export * as ns from", () => {
    writeFileSync(join(dir, "inner.ts"), "export function a() {}");
    const text = 'export { a as b } from "./inner";\nexport * from "./inner";\nexport * as ns from "./inner";\n';
    writeFileSync(join(dir, "index.ts"), text);
    const facts = lowerTypeScript(["inner.ts", "index.ts"].map((rel) => ({ path: join(dir, rel), rel, language: "ts" as const, bytes: 1, built: false, generatedHeader: false })));
    expect(facts.imports.filter((imp) => imp.file === "index.ts").map((imp) => `${imp.local} ${imp.imported} ${imp.from} ${imp.reexport}`)).toEqual(["b a inner.ts true", "* * inner.ts true", "ns * inner.ts true"]);
  });

  it("takes a field holding a lambda set in a method other than the constructor (postmark.js initHttpClient)", () => {
    const facts = lower("export class C { client!: any; init(o) { this.client = o.fetch ?? ((input, init) => fetch(input, init)); } }");
    const field = facts.classes.find((item) => item.name === "C")!.fields.find((item) => item.name === "client")!;
    expect(field.value && render(field.value, facts)).toBe("(@o.fetch | fn:<lambda@1>)");
  });
});

// Landing B recall stage: hand-written TypeScript that read nothing. A trimmed copy of Typeform/js-api-client@f972095a
// (MIT): src/index.ts createClient(), src/create-client.ts clientConstructor() and src/forms.ts Forms.
describe("TypeScript recall causes (landing B)", () => {
  it("reads resources a factory builds on an object of functions, the factory being the entry", async () => {
    const model = await readSnippetModel("ts", {
      "package.json": JSON.stringify({ name: "@typeform/api-client", main: "src/index.ts" }),
      "src/create-client.ts": [
        "import axios from 'axios'",
        "",
        "export const clientConstructor = ({ token }: { token: string }) => {",
        "  return {",
        "    request: (args: { url: string; method: string; data?: unknown }) => {",
        "      const { url, method, data } = args",
        "      return axios({ method, url: `https://api.typeform.com${url}`, data, headers: { Authorization: `bearer ${token}` } })",
        "    },",
        "  }",
        "}",
        "",
      ].join("\n"),
      "src/forms.ts": [
        "export interface HTTPClient { request: (args: { url: string; method: string; data?: unknown }) => Promise<unknown> }",
        "",
        "export class Forms {",
        "  constructor(private _http: HTTPClient) {}",
        "",
        "  public get({ uid }: { uid: string }) {",
        "    return this._http.request({ method: 'get', url: `/forms/${uid}` })",
        "  }",
        "",
        "  public create({ data }: { data: unknown }) {",
        "    return this._http.request({ method: 'post', url: `/forms`, data })",
        "  }",
        "}",
        "",
      ].join("\n"),
      "src/index.ts": [
        "import { clientConstructor } from './create-client'",
        "import { Forms } from './forms'",
        "",
        "export const createClient = (args = { token: '' }) => {",
        "  const http = clientConstructor(args)",
        "  return {",
        "    forms: new Forms(http),",
        "    copies: new Forms(http),",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    expect(judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate}`).sort()).toEqual(["GET /forms/{uid}", "POST /forms"]);
    expect(model.methods?.map((method) => method.callPath).sort()).toEqual(expect.arrayContaining(["createClient.forms.get", "createClient.forms.create"]));
  });
});
