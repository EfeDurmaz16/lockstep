// The failing test of a fix plan (design PR 10 section 4.8): a call test (TypeScript, Python, Go) that drives the
// method the reader found, or a presence test (TypeScript, Python) that walks the client at run time for the missing
// operation. Each test starts a loopback HTTP server inside the test file and reaches it through the SDK's own base
// URL option (cut X3); an SDK with no such option, or a call whose arguments cannot be written soundly, gets no test.
// The binding of the call comes from PR 5's published-subject rule (bindPublished) and the constructor option names
// from constructorKeys; both are read by the caller (plan.ts) and handed in here.
import type { EntryPlan, MethodNode, RequestFact } from "../../read/model.js";
import type { PublishedCall } from "../../subjects/published-bind.js";
import { constructorKeys } from "../../subjects/published.js";
import type { FixLanguage, WireExpectation } from "./plan.js";
import { goCallTest } from "./templates/go.js";
import { EXPECTED_MARKER, type ExpectedRequest } from "./templates/marker.js";
import { pythonCallTest, pythonPresenceTest } from "./templates/python.js";
import { tsCallTest, tsPresenceTest } from "./templates/ts.js";

export interface TestInput {
  language: FixLanguage;
  /** call: drive the method that sends the request. presence: walk the region for any method that sends it. */
  shape: "call" | "presence";
  package: { system: string; name: string; version: string };
  entry: EntryPlan;
  /** For a call test: the public method the reader found, and how its parameters fill the request. */
  method?: MethodNode;
  fact?: RequestFact;
  /** For a call test: the binding bindPublished gave the method (src/subjects/published-bind.ts). */
  call?: PublishedCall;
  expectation: WireExpectation;
  /** For a presence test: the public call paths of the operation's region, as read. */
  region?: { name: string; callPaths: string[] };
  fingerprint: string;
  /** Server path prefixes of the reference ("/v1"): a request may carry one in front of the expected path. */
  basePaths?: readonly string[];
}

export interface GeneratedTest {
  /** The file name; the plan's folder is the caller's (fix/<fingerprint>/, or the SDK repository's test folder). */
  file: string;
  text: string;
  runsWith: string;
  shape: "call" | "presence";
}

const TOKEN = "test-token";

/** "lsf_c4ee7c": a fingerprint as part of a file or function name. */
function nameOf(fingerprint: string): string {
  return fingerprint.replace(/[^A-Za-z0-9_]/g, "_");
}

function expectedOf(input: TestInput): ExpectedRequest {
  return {
    method: input.expectation.method.toUpperCase(),
    path: input.expectation.pathExample,
    basePaths: [...(input.basePaths ?? [])].filter((base) => base && base !== "/"),
    query: [...(input.expectation.query ?? [])],
    body: [...(input.expectation.bodyFields ?? [])],
  };
}

function header(input: TestInput, marker: string): string[] {
  const source = input.expectation.source;
  const where = source.file ? `${source.file}${source.line ? `:${source.line}` : ""}` : source.source;
  return [
    `Written by Lockstep (lockstep fix) for finding ${input.fingerprint}. No Lockstep import; no network beyond loopback.`,
    `Expected request: ${input.expectation.method.toUpperCase()} ${input.expectation.pathTemplate}, from ${source.source} ${where}.`,
    `It fails with ${marker} while the finding stands, and passes once ${input.package.name} sends the expected request.`,
  ];
}

const JS_NAME = /^[A-Za-z_$][\w$]*$/;
const PY_NAME = /^[A-Za-z_]\w*$/;

/** "client.customers.update" as source, with bracket access for a part that is not a plain name. */
function jsPath(root: string, callPath: string): string {
  return callPath.split(".").reduce((out, part) => (JS_NAME.test(part) ? `${out}.${part}` : `${out}[${JSON.stringify(part)}]`), root);
}

/** The holes of a path template, in order. */
function holes(template: string): string[] {
  return [...template.matchAll(/\{([^}]*)\}/g)].map((match) => match[1] ?? "");
}

/** Sample value of a hole by its position in the fact's path: "x1", "x2", the values the expected path carries. */
function holeSamples(fact: RequestFact | undefined): Map<string, string> {
  return new Map(holes(fact?.pathTemplate ?? "").map((name, index) => [name, `x${index + 1}`]));
}

/** A sample for a required parameter that no hole, query or body binds, by its declared type. */
function sampleByType(type: string | undefined): unknown {
  const text = (type ?? "").trim();
  if (/^(number|int|float|integer|bigint)\b/i.test(text)) return 1;
  if (/^(boolean|bool)\b/i.test(text)) return true;
  if (/^(string|str)\b/i.test(text) || text === "") return "x";
  return {};
}

/** The base URL option, read off the constructor (constructorKeys) or a positional base URL argument. Undefined: no option. */
function baseUrlOption(entry: EntryPlan): { keys: { baseUrl: string[]; token: string[] }; positional: boolean } | undefined {
  const keys = constructorKeys(entry);
  const positional = (entry.ctor ?? []).some((arg) => arg.kind === "baseUrl");
  return keys.baseUrl.length > 0 || positional ? { keys, positional } : undefined;
}

/* ------------------------------------------------------------------ TypeScript */

function tsConstructArgs(entry: EntryPlan): string | undefined {
  const option = baseUrlOption(entry);
  if (!option) return undefined;
  const options = (keys: { baseUrl?: string; token?: string }): string => {
    const parts = [...(keys.baseUrl ? [`${JSON.stringify(keys.baseUrl)}: api.url`] : []), ...(keys.token ? [`${JSON.stringify(keys.token)}: ${JSON.stringify(TOKEN)}`] : [])];
    return `{ ${parts.join(", ")} }`;
  };
  const ctor = entry.ctor ?? [];
  if (!ctor.length) return options({ baseUrl: option.keys.baseUrl[0], token: option.keys.token[0] });
  const args: string[] = [];
  for (const arg of ctor) {
    if (arg.kind === "token") args.push(JSON.stringify(TOKEN));
    else if (arg.kind === "baseUrl") args.push("api.url");
    else if (arg.kind === "options") args.push(options({ baseUrl: arg.keys.baseUrl ?? (option.positional ? undefined : entry.keywords?.baseUrl), token: arg.keys.token }));
  }
  return args.join(", ");
}

/** The call's arguments from the binding: holes by position or key, the expected query and body names, other required parameters by type. */
function tsCallArgs(input: TestInput, call: PublishedCall, method: MethodNode): string {
  const samples = holeSamples(input.fact);
  const query = Object.fromEntries((input.expectation.query ?? []).map((name) => [name, "x"]));
  // Body keys as the method reads them: the keys the reader bound, and each required wire name under its bound key.
  const body: Record<string, unknown> = {};
  for (const key of Object.values(call.names.body)) body[key] = "x";
  for (const wire of input.expectation.bodyFields ?? []) body[call.names.body[wire] ?? wire] = "x";
  if (call.style === "object") {
    const request: Record<string, unknown> = {};
    for (const [wire, value] of samples) request[call.names.path[wire] ?? wire] = value;
    for (const [wire, value] of Object.entries(query)) request[call.names.query[wire] ?? wire] = value;
    if (call.bodyKey) request[call.bodyKey] = body;
    else Object.assign(request, body);
    return JSON.stringify(request);
  }
  const list: unknown[] = [];
  for (const [wire, value] of samples) {
    const at = call.positions?.path[wire];
    if (at !== undefined) list[at] = value;
  }
  if (call.positions?.query !== undefined && Object.keys(query).length) list[call.positions.query] = query;
  if (typeof call.bodyParam === "number") list[call.bodyParam] = body;
  const required = method.params.reduce((last, param, index) => (!param.optional && !param.variadic && index !== call.optionsIndex ? index : last), -1);
  for (let index = 0; index <= required; index += 1) if (list[index] === undefined) list[index] = sampleByType(method.params[index]?.type);
  return Array.from(list, (value) => (value === undefined ? "undefined" : JSON.stringify(value))).join(", ");
}

/* ---------------------------------------------------------------------- Python */

function pyLiteral(value: string): string {
  return JSON.stringify(value);
}

function pyConstructArgs(entry: EntryPlan): string | undefined {
  const option = baseUrlOption(entry);
  if (!option) return undefined;
  const baseKey = entry.keywords?.baseUrl ?? option.keys.baseUrl[0];
  const tokenKey = entry.keywords?.token ?? option.keys.token[0];
  const ctor = entry.ctor ?? [];
  const kwargs: string[] = [];
  const positional: string[] = [];
  for (const arg of ctor) {
    if (arg.kind === "token") (tokenKey && PY_NAME.test(tokenKey) ? kwargs : positional).push(tokenKey && PY_NAME.test(tokenKey) ? `${tokenKey}=${pyLiteral(TOKEN)}` : pyLiteral(TOKEN));
    else if (arg.kind === "baseUrl") (baseKey && PY_NAME.test(baseKey) ? kwargs : positional).push(baseKey && PY_NAME.test(baseKey) ? `${baseKey}=url` : "url");
    else if (arg.kind === "options") {
      if (arg.keys.baseUrl && PY_NAME.test(arg.keys.baseUrl)) kwargs.push(`${arg.keys.baseUrl}=url`);
      if (arg.keys.token && PY_NAME.test(arg.keys.token)) kwargs.push(`${arg.keys.token}=${pyLiteral(TOKEN)}`);
    }
  }
  if (!ctor.length) {
    if (baseKey && PY_NAME.test(baseKey)) kwargs.push(`${baseKey}=url`);
    if (tokenKey && PY_NAME.test(tokenKey)) kwargs.push(`${tokenKey}=${pyLiteral(TOKEN)}`);
  }
  if (![...positional, ...kwargs].some((arg) => arg === "url" || arg.endsWith("=url"))) return undefined;
  // Keywords after positionals, each name once.
  return [...positional, ...[...new Set(kwargs)]].join(", ");
}

/** The import name of a Python package: the first folder of the entry file, under src/ when the package uses that layout. */
function pythonModule(entry: EntryPlan): string | undefined {
  const parts = (entry.file ?? "").split("/").filter(Boolean);
  const rest = parts[0] === "src" ? parts.slice(1) : parts;
  const first = rest.length > 1 ? rest[0] : rest[0]?.replace(/\.py$/, "");
  return first && PY_NAME.test(first) ? first : undefined;
}

function snake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9_]/g, "_").toLowerCase();
}

function pyCallKwargs(input: TestInput, call: PublishedCall, method: MethodNode): { kwargs: Record<string, unknown>; extra: Record<string, unknown> } | undefined {
  const names = new Set(method.params.map((param) => param.name));
  const kwargs: Record<string, unknown> = {};
  for (const [wire, value] of holeSamples(input.fact)) {
    const name = call.names.path[wire] ?? [wire, snake(wire)].find((candidate) => names.has(candidate));
    if (!name) return undefined;
    kwargs[name] = value;
  }
  for (const param of method.params) {
    if (param.optional || param.variadic || param.name === "self" || kwargs[param.name] !== undefined) continue;
    kwargs[param.name] = sampleByType(param.type);
  }
  const extra: Record<string, unknown> = {};
  for (const name of [...(input.expectation.query ?? []), ...(input.expectation.bodyFields ?? [])]) {
    const keyword = call.names.query[name] ?? call.names.body[name] ?? (names.has(name) ? name : snake(name));
    if (PY_NAME.test(keyword) && kwargs[keyword] === undefined) extra[keyword] = "x";
  }
  return { kwargs, extra };
}

/* -------------------------------------------------------------------------- Go */

const GO_IDENT = /^[A-Za-z_]\w*$/;
const GO_BUILTIN = new Set(["string", "bool", "byte", "rune", "error", "any", "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64", "float32", "float64"]);

/** A Go argument for a parameter by its declared type; undefined when no sound sample exists. */
function goSample(type: string | undefined, name: string, hole: string | undefined): string | undefined {
  const text = (type ?? "").replace(/\s+/g, "");
  if (text === "context.Context") return "ctx";
  if (hole !== undefined) return text === "string" ? JSON.stringify(hole) : undefined;
  if (text === "string") return JSON.stringify("x");
  if (/^u?int(8|16|32|64)?$|^float(32|64)$/.test(text)) return "1";
  if (text === "bool") return "true";
  if (text === "any" || text === "interface{}" || text.startsWith("[]") || text.startsWith("map[") || text.startsWith("func(")) return "nil";
  const pointer = /^\*([A-Za-z_]\w*)$/.exec(text);
  if (pointer && !GO_BUILTIN.has(pointer[1]!)) return `&sdk.${pointer[1]}{}`;
  const plain = /^([A-Z]\w*)$/.exec(text);
  if (plain) return `sdk.${plain[1]}{}`;
  void name;
  return undefined;
}

function goConstruct(entry: EntryPlan): string | undefined {
  const option = baseUrlOption(entry);
  const constructor = entry.exportName;
  if (!option || !constructor || !GO_IDENT.test(constructor)) return undefined;
  const args: string[] = [];
  for (const arg of entry.ctor ?? []) {
    if (arg.kind === "token") args.push(JSON.stringify(TOKEN));
    else if (arg.kind === "baseUrl") args.push("server.URL");
    else if (arg.kind === "options") {
      // Go options are functions: WithBaseURL(server.URL), WithToken("...").
      if (arg.keys.token && GO_IDENT.test(arg.keys.token)) args.push(`sdk.${arg.keys.token}(${JSON.stringify(TOKEN)})`);
      if (arg.keys.baseUrl && GO_IDENT.test(arg.keys.baseUrl)) args.push(`sdk.${arg.keys.baseUrl}(server.URL)`);
    }
  }
  if (!args.some((arg) => arg.includes("server.URL"))) return undefined;
  return `sdk.${constructor}(${args.join(", ")})`;
}

function goCall(input: TestInput, method: MethodNode): string | undefined {
  // A Go struct of body or query fields cannot be filled without its field names: those findings get a wire repro.
  if (input.expectation.query?.length || input.expectation.bodyFields?.length) return undefined;
  const parts = method.callPath.split(".");
  if (!parts.every((part) => GO_IDENT.test(part))) return undefined;
  const byHole = new Map<number, string>();
  const samples = [...holeSamples(input.fact).values()];
  const route = method.routes?.find((row) => row.request === input.fact?.id) ?? method.routes?.[0];
  (route?.holes ?? input.fact?.binding?.holes ?? []).forEach((ref, index) => {
    if (ref && !ref.keyPath?.length && samples[index] !== undefined) byHole.set(ref.index, samples[index]!);
  });
  const args: string[] = [];
  for (const [index, param] of method.params.entries()) {
    if (param.variadic) continue;
    const sample = goSample(param.type, param.name, byHole.get(index));
    if (sample === undefined) return undefined;
    args.push(sample);
  }
  return `client.${parts.join(".")}(${args.join(", ")})`;
}

/* ---------------------------------------------------------------------- testFor */

/** undefined when the test cannot be written soundly (no entry plan, no base URL option, no method for a call test). */
export function testFor(input: TestInput): GeneratedTest | undefined {
  const name = nameOf(input.fingerprint);
  const expected = expectedOf(input);
  const title = `lockstep ${input.fingerprint}: ${input.package.name} sends ${input.expectation.method.toUpperCase()} ${input.expectation.pathTemplate}`;
  const call = input.shape === "call" ? input.call : undefined;
  const method = input.shape === "call" ? input.method : undefined;
  if (input.shape === "call" && (!call || !method)) return undefined;
  if (input.shape === "presence" && !input.region) return undefined;

  if (input.language === "ts") {
    if (input.entry.kind !== "class" || !input.entry.exportName) return undefined;
    const constructArgs = tsConstructArgs(input.entry);
    if (constructArgs === undefined) return undefined;
    const file = `lockstep_${name}_test.mjs`;
    const data = { title, header: header(input, EXPECTED_MARKER), packageName: input.package.name, entryExport: input.entry.exportName, constructArgs, expected };
    const text = call && method ? tsCallTest({ ...data, call: `${jsPath("client", method.callPath)}(${tsCallArgs(input, call, method)})` }) : tsPresenceTest({ ...data, region: input.region!.callPaths });
    return { file, text, runsWith: `node --test ${file}`, shape: input.shape };
  }

  if (input.language === "python") {
    if (input.entry.kind !== "class" || !input.entry.exportName || !PY_NAME.test(input.entry.exportName)) return undefined;
    const module = pythonModule(input.entry);
    const constructArgs = pyConstructArgs(input.entry);
    if (!module || constructArgs === undefined) return undefined;
    const file = `lockstep_${name}_test.py`;
    const data = { title, header: header(input, EXPECTED_MARKER), module, entryClass: input.entry.exportName, constructArgs, expected };
    if (call && method) {
      const args = pyCallKwargs(input, call, method);
      if (!args) return undefined;
      return { file, text: pythonCallTest({ ...data, callPath: method.callPath, ...args }), runsWith: `python -m unittest ${file}`, shape: "call" };
    }
    return { file, text: pythonPresenceTest({ ...data, region: input.region!.callPaths }), runsWith: `python -m unittest ${file}`, shape: "presence" };
  }

  // Go: call tests only (cut X2).
  if (!method || input.package.system !== "go") return undefined;
  const construct = goConstruct(input.entry);
  const goCallText = goCall(input, method);
  if (!construct || !goCallText) return undefined;
  const file = `lockstep_${name}_test.go`;
  return { file, text: goCallTest({ title, header: header(input, EXPECTED_MARKER), importPath: input.package.name, construct, call: goCallText, name, expected }), runsWith: "go test ./...", shape: "call" };
}
