// A code snippet in a docs block, read through PR 4's frontends (design PR 9 decision 4: no tokenizer and no
// parser of our own). The snippet is written to the scratch folder, lowered by the frontend for its
// language (programFactsOf), and the program facts are read for client construction and call chains:
// `const resend = new Resend(...)` then `resend.emails.send({...})` is the SdkCall ["emails", "send"]. A
// script that speaks HTTP itself (fetch, axios, requests, httpx, Go net/http) gives a WireCall.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { languageInfo, type LanguageId } from "../../lang.js";
import { operationKey } from "../../match/key.js";
import { dottedText, fromMatches } from "../../read/eval/program.js";
import type { Expr, FnIR, ImportIR, ProgramFacts } from "../../read/facts.js";
import { hasNameGuess, type SdkModel } from "../../read/model.js";
import { findHoles, holeTable, type HoleTable } from "../holes.js";
import type { DocValue, NotLowered, SdkCall, Span, WireCall } from "../types.js";
import { parseBodyText, splitUrl, wireBodyOf, wireHostOf } from "./curl.js";

export interface SdkLowerContext {
  packages: ReadonlyArray<{ name: string; language: LanguageId; model?: SdkModel }>;
  scratch: string;
}

export type SdkLowered = SdkCall | WireCall | NotLowered;

/** Imports that are HTTP clients: a call through them is a wire call, never an SDK call. */
const HTTP_LIBS = new Set(["axios", "node-fetch", "cross-fetch", "undici", "got", "ky", "requests", "httpx", "aiohttp", "urllib3", "net/http"]);
/** Imports that are the language's own library or plumbing, never an API's SDK. */
const NOT_SDK = new Set([
  "fs", "path", "os", "crypto", "http", "https", "url", "util", "stream", "buffer", "events", "child_process", "process", "dotenv", "dotenv/config",
  "json", "sys", "asyncio", "typing", "datetime", "time", "base64", "hashlib", "hmac", "uuid", "logging", "re", "pathlib", "dataclasses",
  "fmt", "context", "log", "strings", "bytes", "io", "errors", "encoding/json", "io/ioutil", "net/url", "time", "os/signal",
]);

const EXTENSION: Partial<Record<LanguageId, string>> = { ts: ".ts", js: ".js", python: ".py", go: ".go" };
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

interface Item {
  code: string;
  language: LanguageId;
  holes: HoleTable;
}

interface Prepared {
  rel: string;
  /** Lines added in front of the snippet so the frontend reads it (Go: a package clause, a main function). */
  shift: number;
}

function prepare(item: Item, index: number, goPackages: readonly string[] = []): { text: string; prepared: Prepared } | undefined {
  const extension = EXTENSION[item.language];
  if (!extension) return undefined;
  const rel = `b${String(index).padStart(5, "0")}${extension}`;
  if (item.language !== "go" || /^\s*package\s+\w+/m.test(item.code)) return { text: item.code, prepared: { rel, shift: 0 } };
  // A docs fragment leaves its imports out. Standard-library packages it names get an import line, as goimports
  // would add, so `http.NewRequest` resolves to net/http (G9-09: every Go net/http block read as no call).
  const imports = /^import\b/m.test(item.code) ? [] : [...goStdImports(item.code), ...goPackages.filter((path) => usesGoName(item.code, goLocalName(path)))];
  const head = imports.length ? `package main\nimport (\n${imports.map((path) => `"${path}"`).join("\n")}\n)\n` : "package main\n";
  const headLines = imports.length ? imports.length + 3 : 1;
  if (/^(import|func|type|var|const)\b/m.test(item.code)) return { text: `${head}${item.code}`, prepared: { rel, shift: headLines } };
  return { text: `${head}func main() {\n${item.code}\n}\n`, prepared: { rel, shift: headLines + 1 } };
}

/** Standard-library packages a Go fragment names by their usual local name, in a stable order. */
const GO_STD: ReadonlyArray<readonly [string, string]> = [
  ["http", "net/http"], ["url", "net/url"], ["strings", "strings"], ["bytes", "bytes"], ["json", "encoding/json"],
  ["os", "os"], ["io", "io"], ["fmt", "fmt"], ["log", "log"], ["context", "context"], ["time", "time"],
];

/** The name a Go module path is used by: its last element without a /vN suffix and a go- or -go affix (stripe-go/v87: stripe). */
export function goLocalName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  const last = /^v\d+$/.test(parts.at(-1) ?? "") ? parts.at(-2) : parts.at(-1);
  return (last ?? "").replace(/^go-/, "").replace(/-go$/, "").replace(/[^A-Za-z0-9_]/g, "");
}

function usesGoName(code: string, local: string): boolean {
  return local.length > 0 && new RegExp(`(^|[^\\w.])${local}\\.[A-Z]`, "m").test(code);
}

function goStdImports(code: string): string[] {
  return GO_STD.filter(([local]) => new RegExp(`(^|[^\\w.])${local}\\.[A-Z]`, "m").test(code)).map(([, path]) => path);
}

function lineSpan(code: string, line: number): Span {
  let start = 0;
  for (let k = 1; k < line && start !== -1; k += 1) {
    const next = code.indexOf("\n", start);
    start = next === -1 ? -1 : next + 1;
  }
  if (start === -1 || line < 1) return { start: 0, end: code.length };
  const end = code.indexOf("\n", start);
  return { start, end: end === -1 ? code.length : end };
}

/** What one file of the lowered program binds: variables to their values, and imported names to packages. */
interface Scope {
  file: string;
  env: Map<string, Expr>;
  imports: Map<string, ImportIR>;
}

function scopeOf(facts: ProgramFacts, file: string, fns: readonly FnIR[]): Scope {
  const env = new Map<string, Expr>();
  for (const [key, value] of Object.entries(facts.constants)) {
    if (key.startsWith(`${file}#`)) env.set(key.slice(file.length + 1), value);
  }
  for (const fn of fns) for (const assign of fn.assigns) if (!env.has(assign.target) && assign.value.k !== "unknown") env.set(assign.target, assign.value);
  const imports = new Map<string, ImportIR>();
  for (const imp of facts.imports) if (imp.file === file && !imp.reexport) imports.set(imp.local, imp);
  return { file, env, imports };
}

function resolveVar(expr: Expr, scope: Scope): Expr {
  let at = expr;
  for (let hops = 0; hops < 8 && at.k === "var" && !scope.imports.has(at.name); hops += 1) {
    const bound = scope.env.get(at.name);
    if (!bound || bound === at) break;
    at = bound;
  }
  return at;
}

/** The text of a string expression with every part no reader can see written "{name}". Undefined when it is not text. */
function textOf(expr: Expr, scope: Scope, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  const at = resolveVar(expr, scope);
  switch (at.k) {
    case "lit":
      return at.v;
    case "num":
      return String(at.v);
    case "concat": {
      const parts = at.parts.map((part) => textOf(part, scope, depth + 1) ?? `{${slotName(part)}}`);
      return parts.join("");
    }
    case "fmt": {
      const template = textOf(at.template, scope, depth + 1);
      if (template === undefined) return undefined;
      let next = 0;
      const fill = (name?: string): string => {
        const arg = name !== undefined && !/^\d+$/.test(name) ? at.args.find((item) => item.name === name) ?? at.args[next] : at.args[name !== undefined ? Number(name) : next];
        next += 1;
        return arg ? (textOf(arg.value, scope, depth + 1) ?? `{${slotName(arg.value)}}`) : `{${name ?? "value"}}`;
      };
      if (at.style === "printf" || at.style === "percent") return template.replace(/%(?:\(([A-Za-z_]\w*)\))?[-+# 0]*\d*(?:\.\d+)?[sdvqfxi]/g, (_whole, name?: string) => fill(name));
      return template.replace(/\{([^{}]*)\}/g, (_whole, inner: string) => fill(inner.split(/[:!]/)[0]!.trim() || undefined));
    }
    default:
      return undefined;
  }
}

function slotName(expr: Expr): string {
  if (expr.k === "var" || expr.k === "param" || expr.k === "field") return (expr.k === "field" ? expr.name : expr.name).replace(/[^\w-]/g, "_");
  return "value";
}

/** The raw text a lowering hole stands for: the variable or field chain as the snippet writes it. */
function rawOf(expr: Expr): string {
  return dottedText(expr) ?? (expr.k === "unknown" ? expr.text : slotName(expr));
}

function docOf(expr: Expr, scope: Scope, table: HoleTable, depth = 0): DocValue {
  if (depth > 12) return { t: "hole", hole: table.add(rawOf(expr), slotName(expr)) };
  const at = resolveVar(expr, scope);
  switch (at.k) {
    case "lit":
      return table.value(at.v);
    case "num":
      return { t: "lit", v: at.v };
    case "bool":
      return { t: "lit", v: at.v };
    case "null":
      return { t: "lit", v: null };
    case "arr":
      return { t: "arr", items: at.items.map((item) => docOf(item, scope, table, depth + 1)) };
    case "obj":
      return { t: "obj", fields: at.entries.map((entry) => [entry.key, docOf(entry.value, scope, table, depth + 1)]) };
    case "new":
      // A Go composite literal (&resend.SendEmailRequest{From: ...}) or a typed struct: its named fields.
      if (at.args.length && at.args.every((arg) => arg.name !== undefined)) return { t: "obj", fields: at.args.map((arg) => [arg.name!, docOf(arg.value, scope, table, depth + 1)]) };
      break;
    case "call": {
      // JSON.stringify(x) and json.dumps(x) stand for x.
      const callee = dottedText(at.callee);
      if ((callee === "JSON.stringify" || callee === "json.dumps") && at.args[0]) return docOf(at.args[0].value, scope, table, depth + 1);
      break;
    }
    case "concat":
    case "fmt": {
      const text = textOf(at, scope);
      if (text !== undefined && !/\{[\w-]*\}/.test(text)) return table.value(text);
      break;
    }
    case "cond":
      if (at.branches[0]) return docOf(at.branches[0], scope, table, depth + 1);
      break;
    default:
      break;
  }
  const raw = expr.k === "var" || expr.k === "field" ? rawOf(expr) : rawOf(at);
  return { t: "hole", hole: table.add(raw, slotName(expr.k === "var" || expr.k === "field" ? expr : at)) };
}

/** A field chain down to a root variable: resend.emails.send gives root "resend", chain ["emails", "send"]. */
function chainOf(callee: Expr, scope: Scope): { root: string; chain: string[] } | undefined {
  const chain: string[] = [];
  let at: Expr = callee;
  for (let hops = 0; hops < 16; hops += 1) {
    if (at.k === "field") {
      chain.unshift(at.name);
      at = at.obj;
      continue;
    }
    if (at.k === "var") {
      if (scope.imports.has(at.name)) return { root: at.name, chain };
      const bound = scope.env.get(at.name);
      // A variable that holds part of a chain (`const emails = resend.emails`) is read through.
      if (bound && (bound.k === "field" || bound.k === "var")) {
        at = bound;
        continue;
      }
      return { root: at.name, chain };
    }
    return undefined;
  }
  return undefined;
}

interface Client {
  package: string;
  /** Names the chain starts with when the root is an imported name rather than a module ("Emails" in `from resend import Emails`). */
  prefix: string[];
}

function sdkPackage(from: string, language: LanguageId, context: SdkLowerContext): string | undefined {
  const spec = from.replace(/^["']|["']$/g, "");
  if (!spec || spec.startsWith(".") || spec.startsWith("/")) return undefined;
  if (HTTP_LIBS.has(spec) || NOT_SDK.has(spec) || spec.startsWith("node:")) return undefined;
  const family = (id: LanguageId) => (id === "ts" || id === "js" ? "ts" : id);
  const given = context.packages.filter((pkg) => family(pkg.language) === family(language));
  if (!given.length) return spec;
  const hit = given.find((pkg) => fromMatches(spec, pkg.name) || spec.split(/[/.]/).includes(pkg.name) || spec.startsWith(`${pkg.name}.`));
  return hit?.name;
}

/** The SDK a variable or an imported name stands for, when it is one. */
function clientOf(name: string, scope: Scope, language: LanguageId, context: SdkLowerContext, depth = 0): Client | undefined {
  if (depth > 6) return undefined;
  const imp = scope.imports.get(name);
  if (imp) {
    const pkg = sdkPackage(imp.from, language, context);
    if (!pkg) return undefined;
    const module = imp.imported === "*" || imp.imported === "default";
    return { package: pkg, prefix: module ? [] : [imp.imported] };
  }
  const bound = scope.env.get(name);
  if (!bound) return undefined;
  const made = constructorOf(bound, scope, language, context, depth + 1);
  if (made) return { package: made.package, prefix: [] };
  if (bound.k === "var") return clientOf(bound.name, scope, language, context, depth + 1);
  return undefined;
}

/** `new Resend(...)`, `Resend(...)`, `resend.NewClient(...)`: a value built by an SDK's constructor. */
function constructorOf(expr: Expr, scope: Scope, language: LanguageId, context: SdkLowerContext, depth = 0): Client | undefined {
  if (expr.k === "new") {
    // A Go composite literal (&stripe.CustomerListParams{}) is a value, not a client: its methods are not API calls.
    if (language === "go") return undefined;
    const root = expr.type.replace(/^&/, "").split(".")[0]!;
    const client = clientOf(root, scope, language, context, depth + 1);
    return client && scope.imports.has(root) ? client : undefined;
  }
  if (expr.k === "call") {
    const chain = chainOf(expr.callee, scope);
    if (!chain || !scope.imports.has(chain.root)) return undefined;
    const client = clientOf(chain.root, scope, language, context, depth + 1);
    // resend.NewClient(...), Resend(...), stripe.Client(...): a constructor name, not a call path into the API.
    const last = chain.chain.at(-1) ?? client?.prefix.at(-1) ?? chain.root;
    // In Go an exported function is capitalized anyway (stripe.String): only a New... function makes a client.
    const constructor = language === "go" ? /^New\w*$/ : /^(New\w*|new\w*|[A-Z]\w*)$/;
    if (client && constructor.test(last) && chain.chain.length <= 1) return client;
  }
  return undefined;
}

function argsOf(args: readonly { name?: string; value: Expr; spread?: boolean }[], scope: Scope, table: HoleTable): { args: DocValue[]; named: Record<string, DocValue> } {
  const positional: DocValue[] = [];
  const named: Record<string, DocValue> = {};
  for (const arg of args) {
    if (arg.spread) continue;
    if (arg.name !== undefined) Object.defineProperty(named, arg.name, { value: docOf(arg.value, scope, table), enumerable: true, writable: true, configurable: true });
    else positional.push(docOf(arg.value, scope, table));
  }
  const [only] = positional;
  if (positional.length === 1 && only?.t === "obj" && !Object.keys(named).length) {
    for (const [key, value] of only.fields) Object.defineProperty(named, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return { args: positional, named };
}

const norm = (text: string): string => text.replace(/[_-]/g, "").toLowerCase();

/** The SDK method a chain names, read from SdkModel.methods: an exact call path first, else a unique suffix. */
function resolveChain(chain: readonly string[], model: SdkModel | undefined): SdkCall["resolved"] {
  if (!model?.methods.length) return undefined;
  const want = norm(chain.join("."));
  let method = model.methods.find((item) => norm(item.callPath) === want);
  if (!method) {
    const tails = model.methods.filter((item) => norm(item.callPath).endsWith(`.${want}`));
    if (tails.length === 1) method = tails[0];
  }
  if (!method) return undefined;
  const target = method.aliasOf ? model.methods.find((item) => item.callPath === method!.aliasOf) ?? method : method;
  const all = target.requests.map((id) => model.requests.find((fact) => fact.id === id)).filter((fact) => fact !== undefined);
  // A Python read in dual mode can hold a second fact for one request with a verb guessed from the method name.
  const read = all.filter((fact) => !hasNameGuess(fact));
  const facts = read.length ? read : all;
  const shapes = new Set(facts.map((fact) => fact.shape));
  const fact = shapes.size === 1 ? facts[0] : undefined;
  if (fact) return { callPath: method.callPath, operation: operationKey(fact.verb, fact.pathTemplate), requestFact: fact.id };
  // A method whose request ids are not in model.requests (a Python read keeps its own fact ids on the route) is
  // resolved from its routes, when they agree on one shape.
  const routeShapes = new Set((facts.length ? [] : target.routes ?? []).map((route) => route.shape));
  const route = routeShapes.size === 1 ? target.routes![0] : undefined;
  const verb = route?.shape.split(" ")[0];
  return { callPath: method.callPath, ...(route && verb ? { operation: operationKey(verb, route.path) } : {}) };
}

/** A wire call built from a URL expression, a method, and the options a client takes. */
function scriptCall(
  url: Expr | undefined,
  method: string,
  options: { headers?: Expr; body?: Expr; bodyEncoding?: "json" | "form" | "text"; query?: Expr },
  scope: Scope,
  table: HoleTable,
  span: Span,
): WireCall | undefined {
  if (!url) return undefined;
  const text = textOf(url, scope);
  if (text === undefined || !/^(https?:\/\/|\/|\{)/i.test(text.trim())) return undefined;
  const parts = splitUrl(text);
  const headers: WireCall["headers"] = [];
  const headerObj = options.headers ? resolveVar(options.headers, scope) : undefined;
  if (headerObj?.k === "obj") for (const entry of headerObj.entries) headers.push([entry.key, docOf(entry.value, scope, table)]);
  const query: WireCall["query"] = parts.query.map(([name, value]) => [name, table.value(value)]);
  const queryObj = options.query ? resolveVar(options.query, scope) : undefined;
  if (queryObj?.k === "obj") for (const entry of queryObj.entries) query.push([entry.key, docOf(entry.value, scope, table)]);
  let body: WireCall["body"];
  if (options.body) {
    const raw = resolveVar(options.body, scope);
    const literal = raw.k === "lit" ? raw.v : raw.k === "call" && raw.args[0] && /^(strings\.NewReader|bytes\.NewBufferString|bytes\.NewBuffer|bytes\.NewReader)$/.test(dottedText(raw.callee) ?? "") ? textOf(raw.args[0].value, scope) : undefined;
    const contentType = headers.find(([name]) => name.toLowerCase() === "content-type")?.[1];
    const typeText = contentType?.t === "lit" && typeof contentType.v === "string" ? contentType.v : undefined;
    if (literal !== undefined) body = wireBodyOf(parseBodyText(literal, typeText), table, typeText);
    else {
      const value = docOf(options.body, scope, table);
      const encoding = options.bodyEncoding ?? "json";
      body = { encoding, value, fields: value.t === "obj" ? value.fields.map(([key]) => key) : [] };
    }
  }
  const host = wireHostOf(text, parts);
  return { kind: "wire", method: method.toUpperCase(), ...(host !== undefined ? { host } : {}), path: parts.path, query, headers, ...(body ? { body } : {}), via: "script", span };
}

function entry(obj: Expr | undefined, key: string, scope: Scope): Expr | undefined {
  const at = obj ? resolveVar(obj, scope) : undefined;
  return at?.k === "obj" ? at.entries.find((item) => item.key === key)?.value : undefined;
}

function litOf(expr: Expr | undefined, scope: Scope): string | undefined {
  return expr ? textOf(expr, scope) : undefined;
}

/** fetch, axios, requests, httpx and Go net/http calls in one file. Go headers are read from req.Header.Set calls. */
function wireCallsOf(fns: readonly FnIR[], scope: Scope, table: HoleTable, code: string, shift: number): WireCall[] {
  const out: WireCall[] = [];
  const httpRoot = (name: string): string | undefined => {
    const imp = scope.imports.get(name);
    if (imp) return HTTP_LIBS.has(imp.from) ? imp.from : undefined;
    if (name === "fetch" || name === "axios" || name === "requests" || name === "httpx") return name;
    // requests.Session(), httpx.Client(): a session built on an HTTP library.
    const bound = scope.env.get(name);
    if (bound?.k === "call") {
      const chain = chainOf(bound.callee, scope);
      if (chain && /^(Session|Client|AsyncClient|create)$/.test(chain.chain.at(-1) ?? "")) return httpRoot(chain.root);
    }
    return undefined;
  };
  for (const fn of fns) {
    for (const call of fn.calls) {
      const expr = call.expr;
      if (expr.k !== "call") continue;
      const span = lineSpan(code, call.at.line - shift);
      const chain = chainOf(expr.callee, scope);
      if (!chain) continue;
      const lib = httpRoot(chain.root);
      if (!lib) continue;
      const [first, second, third] = expr.args;
      const named = (name: string) => expr.args.find((arg) => arg.name === name)?.value;
      const verb = chain.chain.length ? chain.chain[0]!.toLowerCase() : undefined;
      let wire: WireCall | undefined;
      if (lib === "fetch" || lib === "node-fetch" || lib === "cross-fetch" || lib === "undici") {
        if (chain.chain.length && chain.chain[0] !== "fetch") continue;
        const init = second?.value;
        wire = scriptCall(first?.value, litOf(entry(init, "method", scope), scope) ?? "GET", { headers: entry(init, "headers", scope), body: entry(init, "body", scope) }, scope, table, span);
      } else if (lib === "axios") {
        if (!chain.chain.length || verb === "request") {
          const config = first?.value;
          wire = scriptCall(entry(config, "url", scope), litOf(entry(config, "method", scope), scope) ?? "GET", { headers: entry(config, "headers", scope), body: entry(config, "data", scope), query: entry(config, "params", scope) }, scope, table, span);
        } else if (verb && VERBS.has(verb)) {
          const hasData = verb === "post" || verb === "put" || verb === "patch";
          const config = (hasData ? third : second)?.value;
          wire = scriptCall(first?.value, verb, { headers: entry(config, "headers", scope), ...(hasData && second ? { body: second.value } : {}), query: entry(config, "params", scope) }, scope, table, span);
        }
      } else if (lib === "requests" || lib === "httpx") {
        const positional = expr.args.filter((arg) => arg.name === undefined);
        let method = verb;
        let url = positional[0]?.value;
        if (verb === "request") {
          method = litOf(positional[0]?.value ?? named("method"), scope);
          url = positional[1]?.value ?? named("url");
        } else url = url ?? named("url");
        if (!method || (verb !== "request" && !VERBS.has(method))) continue;
        const json = named("json");
        const data = named("data") ?? named("content");
        wire = scriptCall(url, method, { headers: named("headers"), query: named("params"), ...(json ? { body: json, bodyEncoding: "json" as const } : data ? { body: data, bodyEncoding: "form" as const } : {}) }, scope, table, span);
      } else if (lib === "net/http") {
        const name = chain.chain[0];
        if (name === "NewRequest" || name === "NewRequestWithContext") {
          const shiftArgs = name === "NewRequestWithContext" ? 1 : 0;
          const args = expr.args.slice(shiftArgs);
          wire = scriptCall(args[1]?.value, litOf(args[0]?.value, scope) ?? "GET", { ...(args[2] && args[2].value.k !== "null" ? { body: args[2].value } : {}) }, scope, table, span);
          const target = fn.assigns.find((assign) => assign.value === expr || (assign.value.k === "call" && assign.at.line === call.at.line && dottedText(assign.value.callee) === dottedText(expr.callee)))?.target;
          if (wire && target) {
            for (const other of fn.calls) {
              const setter = dottedText(other.expr.k === "call" ? other.expr.callee : { k: "null" });
              if (other.expr.k !== "call" || (setter !== `${target}.Header.Set` && setter !== `${target}.Header.Add`)) continue;
              const headerName = litOf(other.expr.args[0]?.value, scope);
              if (headerName && other.expr.args[1]) wire.headers.push([headerName, docOf(other.expr.args[1].value, scope, table)]);
            }
          }
        } else if (name === "Get" || name === "Head") {
          wire = scriptCall(first?.value, name, {}, scope, table, span);
        } else if (name === "Post") {
          wire = scriptCall(first?.value, "POST", { ...(third ? { body: third.value } : {}) }, scope, table, span);
        }
      }
      if (wire) out.push(wire);
    }
  }
  return out;
}

function sdkCallsOf(fns: readonly FnIR[], scope: Scope, item: Item, context: SdkLowerContext, shift: number): SdkCall[] {
  const out: SdkCall[] = [];
  for (const fn of fns) {
    for (const call of fn.calls) {
      const expr = call.expr;
      if (expr.k !== "call") continue;
      const chain = chainOf(expr.callee, scope);
      if (!chain) continue;
      const client = clientOf(chain.root, scope, item.language, context);
      if (!client) continue;
      // The constructor itself is not a call into the API.
      if (constructorOf(expr, scope, item.language, context)) continue;
      const path = [...client.prefix, ...chain.chain];
      if (!path.length) continue;
      const { args, named } = argsOf(expr.args, scope, item.holes);
      const spread = expr.args.some((arg) => arg.spread);
      const model = context.packages.find((pkg) => pkg.name === client.package)?.model;
      const resolved = resolveChain(path, model);
      out.push({ kind: "sdk", language: item.language, package: client.package, chain: path, args, named, ...(resolved ? { resolved } : {}), ...(spread ? { spread } : {}), span: lineSpan(item.code, call.at.line - shift) });
    }
  }
  return out;
}

/**
 * Lowers many snippets at once: one program per frontend family, written to one scratch folder and read once, then
 * removed. The result is in input order. A language with no syntax frontend (Java, PHP, Ruby, C# today) gives one
 * NotLowered no-call-found per snippet; a snippet with no SDK or wire call gives [] (the caller tries the raw-HTTP
 * readers next), or parse-failed when the frontend reported an error in it.
 */
export async function lowerSdkBatch(items: ReadonlyArray<{ code: string; language: LanguageId; holes?: HoleTable }>, context: SdkLowerContext): Promise<SdkLowered[][]> {
  const full: Item[] = items.map((item) => ({ code: item.code, language: item.language, holes: item.holes ?? holeTable(item.code, findHoles(item.code, "code")) }));
  const out: SdkLowered[][] = full.map(() => []);
  const families = new Map<string, number[]>();
  full.forEach((item, index) => {
    const info = languageInfo(item.language);
    if (!EXTENSION[item.language] || (info.frontend !== "ts-compiler" && info.frontend !== "tree-sitter")) {
      out[index] = [{ kind: "none", reason: "no-call-found", detail: `no syntax frontend reads ${info.name} snippets yet` }];
      return;
    }
    const family = info.frontend === "ts-compiler" ? "ts" : item.language;
    families.set(family, [...(families.get(family) ?? []), index]);
  });
  if (!families.size) return out;
  mkdirSync(context.scratch, { recursive: true });
  const dir = mkdtempSync(join(context.scratch, `sdk-${createHash("sha256").update(full.map((item) => item.code).join("\0")).digest("hex").slice(0, 8)}-`));
  try {
    for (const [family, indexes] of families) {
      const sub = join(dir, family);
      mkdirSync(sub, { recursive: true });
      const prepared = new Map<number, Prepared>();
      for (const index of indexes) {
        const ready = prepare(full[index]!, index, context.packages.filter((pkg) => pkg.language === "go").map((pkg) => pkg.name));
        if (!ready) continue;
        writeFileSync(join(sub, ready.prepared.rel), ready.text);
        prepared.set(index, ready.prepared);
      }
      const languages = [...new Set(indexes.map((index) => full[index]!.language))];
      // The reader's frontends load only when a page has a snippet in an SDK language.
      const { programFactsOf } = await import("../../read/index.js");
      const { facts } = await programFactsOf(sub, { languages });
      for (const [index, { rel, shift }] of prepared) {
        const item = full[index]!;
        const program = facts.find((each) => each.files.includes(rel)) ?? facts.find((each) => each.fns.some((fn) => fn.file === rel));
        if (!program) {
          out[index] = [{ kind: "none", reason: "parse-failed", detail: `the ${languageInfo(item.language).name} frontend read nothing from the snippet` }];
          continue;
        }
        const fns = program.fns.filter((fn) => fn.file === rel);
        const scope = scopeOf(program, rel, fns);
        const calls: SdkLowered[] = [...sdkCallsOf(fns, scope, item, context, shift), ...wireCallsOf(fns, scope, item.holes, item.code, shift)];
        calls.sort((a, b) => ("span" in a ? a.span.start : 0) - ("span" in b ? b.span.start : 0));
        const errors = program.errors.filter((error) => error.file === rel);
        out[index] = calls.length ? calls : errors.length ? [{ kind: "none", reason: "parse-failed", detail: errors[0]!.reason }] : [];
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

/**
 * Writes the snippet to scratch, lowers it with PR 4's frontend for the language, and reads client construction and call
 * chains from ProgramFacts. Also returns wire calls a script makes with fetch, axios, requests, httpx or net/http.
 */
export async function lowerSdkCalls(code: string, language: LanguageId, context: SdkLowerContext, holes?: HoleTable): Promise<SdkLowered[]> {
  const [result] = await lowerSdkBatch([{ code, language, ...(holes ? { holes } : {}) }], context);
  return result ?? [];
}
