/**
 * Cases from the contract: which calls are worth making for one operation, each with the request
 * the document expects and the answer a stand-in gives. Also the case file: it is parsed and
 * formatted here and written by nobody in this folder (`check --write-cases` writes it).
 */
import { decodeBody, decodeParam } from "../contract/params.js";
import type { Contract, ContractOperation, ContractParam } from "../contract/types.js";
import type { Finding } from "../findings/types.js";
import type { OperationKey } from "../match/key.js";
import { isRecord, type JsonValue } from "../source/json.js";
import type { EvidenceRecord } from "../targets/types.js";
import { header as headerOf } from "../wirekit/exchange.js";
import type { CallMode } from "../wirekit/protocol.js";
import { validateScript, type Script } from "../wirekit/script.js";
import { caseScript, EVOLVE_CHANGES, expectedRequest, pageRequests, stepMatchOf } from "./serialize.js";
import type { BuiltMap, CaseFile, CaseInput, CaseSource, CaseWrites, DeriveOptions, DerivedCases, GenMode, Generated, Matcher, Variant, WireCase } from "./types.js";
import { callProblems, chosenMedia, flatNode, generateCall, nodeType, pointerInto, sameJson, type CallOptions } from "./values.js";

const SCHEMA = "lockstep.cases/v1" as const;
const DEFAULT_SOURCES: readonly CaseSource[] = ["example", "required-only", "all-params", "encoding"];
const DEFAULT_MAX = 6;
/** The walk an iterate case makes on a stand-in. */
const PAGES: Extract<Variant, { kind: "pages" }> = { kind: "pages", pages: 3, perPage: 2 };

/**
 * What one operation does to the target, from the contract's wire safety and the graph's kind.
 * The one rule: cases and flows (src/flows/authored.ts hands this on) claim the same writes for
 * the same operation. Only an unsafe create "creates"; a repeatable write (PUT) "mutates".
 */
export function writesOf(operation: ContractOperation): CaseWrites {
  if (operation.safety === "safe") return "none";
  if (operation.safety === "destructive") return "deletes";
  if (operation.safety === "unsafe" && operation.node.kind.value === "create") return "creates";
  return "mutates";
}

function paramKind(param: ContractParam): "primitive" | "array" | "object" {
  const type = nodeType(flatNode(param.schema, param.schema.node()));
  return type === "array" || type === "object" ? type : "primitive";
}

const SLOT = { path: "/path", query: "/query", header: "/headers", cookie: "/cookies" } as const;

/**
 * The cases of one operation, in the order they are kept when `maxPerOperation` cuts:
 * required-only, all-params (left out when it equals required-only), the iterate case of a
 * paginated operation, one per declared request example, then the encoding cases in declaration
 * order (one per style and explode pair beyond a plain scalar, up to three oneOf branches of the
 * body, a nullable field sent as null, one per multipart part with a declared encoding).
 * Forward-compat cases (`evolve`) are added after the cut. A call the contract does not accept is
 * never a case: when nothing is left the operation is skipped with the reason.
 */
export function deriveCasesFor(contract: Contract, key: string, options: DeriveOptions = {}): DerivedCases {
  const operation = contract.operation(key as OperationKey);
  if (!operation) return { cases: [], skipped: "the contract has no such operation" };
  const seed = options.seed ?? 1;
  const sources = new Set(options.sources ?? DEFAULT_SOURCES);
  const basePath = contract.basePaths[0] ?? "";
  const refusals: string[] = [];
  const cases: WireCase[] = [];
  const writes = writesOf(operation);

  const add = (source: CaseSource, tag: string | undefined, mode: CallMode, generated: Generated<CaseInput>, variant: Variant, tags: readonly string[], extra: { decoded?: Matcher; maxAttempts?: number; mustNotThrow?: boolean } = {}): WireCase | undefined => {
    if (!generated.ok) {
      refusals.push(/^unsupported media type/.test(generated.reason) ? generated.reason : `no contract-valid input: ${generated.pointer} (${generated.reason})`);
      return undefined;
    }
    const id = `${operation.key}#${source}${tag === undefined ? "" : `:${tag}`}`;
    if (cases.some((known) => known.id === id)) return undefined;
    const script = caseScript(operation, generated.value, seed, variant, basePath);
    if (!script.ok) {
      refusals.push(`no contract-valid response: ${script.pointer} (${script.reason})`);
      return undefined;
    }
    const request = expectedRequest(operation, generated.value, basePath);
    if (extra.maxAttempts !== undefined) request.maxAttempts = extra.maxAttempts;
    const made: WireCase = {
      id,
      operationKey: operation.key,
      specPointer: operation.node.pointer,
      source,
      tags: [...new Set([...tags, ...(generated.tags ?? []), ...(script.tags ?? [])])],
      mode,
      input: generated.value,
      built: { invented: [...generated.built.invented], fromExample: [...generated.built.fromExample], fromPool: [...generated.built.fromPool] },
      expect: { request, decoded: extra.decoded ?? { kind: "wire-projection" }, ...(extra.mustNotThrow ? { mustNotThrow: true } : {}) },
      respond: script.value,
      writes,
      seed,
    };
    cases.push(made);
    return made;
  };
  const call = (mode: GenMode, callOptions: CallOptions = {}): Generated<CaseInput> => generateCall(operation, mode, seed, undefined, callOptions);
  const isNew = (generated: Generated<CaseInput>): boolean => generated.ok && !cases.some((known) => known.mode === "call" && sameJson(known.input, generated.value));

  const required = call("required");
  if (sources.has("required-only")) add("required-only", undefined, "call", required, { kind: "none" }, []);

  if (sources.has("all-params")) {
    const full = call("full");
    if (!full.ok || !required.ok || !sameJson(full.value, required.value)) add("all-params", undefined, "call", full, { kind: "none" }, []);
  }

  const fact = operation.node.pagination?.value;
  if (fact && sources.has("required-only") && required.ok) {
    add("required-only", "pages", "iterate", required, PAGES, [], { decoded: { kind: "items", count: PAGES.pages * PAGES.perPage }, maxAttempts: pageRequests(operation, PAGES) });
  }

  if (sources.has("example")) {
    const media = chosenMedia(operation);
    const count = Math.max(media?.examples.length ?? 0, operation.params.some((param) => param.examples.length > 0) ? 1 : 0);
    for (let index = 0; index < Math.min(count, 3); index += 1) {
      const generated = generateCall(operation, "examples", index + 1, undefined);
      if (!generated.ok || generated.built.fromExample.length === 0 || !isNew(generated)) continue;
      add("example", count > 1 ? String(index + 1) : undefined, "call", { ...generated, seed }, { kind: "none" }, []);
    }
  }

  if (sources.has("encoding")) {
    const seenPairs = new Set<string>();
    for (const param of operation.params) {
      const { decl } = param;
      const kind = paramKind(param);
      const plain = (decl.style.style === "form" && (decl.in === "query" || decl.in === "cookie")) || (decl.style.style === "simple" && (decl.in === "path" || decl.in === "header"));
      if (kind === "primitive" && plain) continue;
      const tag = `${decl.style.style}${decl.style.explode ? "" : "-noexplode"}${kind === "primitive" ? "" : `-${kind}`}`;
      if (seenPairs.has(tag)) continue;
      const where = pointerInto(SLOT[decl.in], decl.wire);
      const generated = call("required", { include: [where] });
      const map = generated.ok ? ((decl.in === "path" ? generated.value.path : decl.in === "query" ? generated.value.query : decl.in === "header" ? generated.value.headers : generated.value.cookies) as Record<string, unknown>) : {};
      if (generated.ok && map[decl.wire] === undefined) continue;
      seenPairs.add(tag);
      add("encoding", tag, "call", generated, { kind: "none" }, [`style:${decl.style.style}`, `explode:${decl.style.explode}`, `param:${decl.in}:${decl.wire}`]);
    }
    const media = chosenMedia(operation);
    if (media?.schema) {
      const node = flatNode(media.schema, media.schema.node());
      const branches = Array.isArray(node.oneOf) ? node.oneOf.length : Array.isArray(node.anyOf) ? node.anyOf.length : 0;
      for (let index = 0; index < Math.min(branches, 3) && branches > 1; index += 1) {
        const generated = call("required", { bodyBranch: index });
        if (generated.ok && !isNew(generated)) continue;
        if (!generated.ok) continue;
        add("encoding", `oneOf-${index + 1}`, "call", generated, { kind: "none" }, [`branch:${index}`]);
      }
      if (required.ok && isRecord(required.value.body) && isRecord(node.properties) && media.kind === "json") {
        for (const [name, raw] of Object.entries(node.properties)) {
          const child = flatNode(media.schema, raw);
          const nullable = child.nullable === true || child["x-nullable"] === true || (Array.isArray(child.type) && child.type.includes("null"));
          if (!nullable || child.readOnly === true) continue;
          const input = JSON.parse(JSON.stringify(required.value)) as CaseInput;
          (input.body as Record<string, unknown>)[name] = null;
          if (callProblems(operation, input).length > 0) continue;
          const where = pointerInto("/body", name);
          const built: BuiltMap = { ...required.built, invented: [...required.built.invented.filter((path) => path !== where && !path.startsWith(`${where}/`)), where] };
          add("encoding", `null-${name}`, "call", { ok: true, value: input, built, seed }, { kind: "none" }, [`null:${where}`]);
          break;
        }
      }
      if (media.kind === "multipart" && media.encoding) {
        const full = call("full");
        let parts = 0;
        for (const name of Object.keys(media.encoding)) {
          if (parts >= 3 || !full.ok || !isRecord(full.value.body) || full.value.body[name] === undefined) continue;
          const input = JSON.parse(JSON.stringify(required.ok ? required.value : full.value)) as CaseInput;
          if (!isRecord(input.body)) continue;
          input.body[name] = full.value.body[name];
          if (callProblems(operation, input).length > 0) continue;
          parts += 1;
          add("encoding", `part-${name}`, "call", { ok: true, value: input, built: full.built, seed }, { kind: "none" }, [`part:${name}`, ...(media.encoding[name]?.contentType ? [`part-type:${media.encoding[name]!.contentType}`] : [])]);
        }
      }
    }
  }

  const max = options.maxPerOperation ?? DEFAULT_MAX;
  if (cases.length > max) cases.length = Math.max(max, 0);

  if ((options.evolve || sources.has("forward-compat")) && required.ok) {
    for (const change of EVOLVE_CHANGES) {
      const script = caseScript(operation, required.value, seed, { kind: "evolve", change }, basePath);
      // A change the response has no place for is not a case and not a skip.
      if (!script.ok) continue;
      add("forward-compat", change, "call", required, { kind: "evolve", change }, [`evolve:${change}`], { mustNotThrow: true });
    }
  }

  if (cases.length > 0) return { cases };
  return { cases, skipped: refusals[0] ?? "no case source applies to this operation" };
}

/** Every operation of the contract (or the ones named), in document order; operations with no case are listed with the reason. */
export function deriveCases(contract: Contract, options: DeriveOptions = {}): CaseFile {
  const wanted = options.operations === undefined ? undefined : new Set(options.operations);
  const cases: WireCase[] = [];
  const skipped: CaseFile["skipped"] = [];
  for (const key of contract.keys()) {
    if (wanted && !wanted.has(key)) continue;
    const derived = deriveCasesFor(contract, key, options);
    cases.push(...derived.cases);
    if (derived.skipped !== undefined) skipped.push({ operationKey: key, reason: derived.skipped });
  }
  return { schema: SCHEMA, contract: contract.digest, cases, skipped };
}

/* ---------------------------------------------------------------- case file */

const SOURCES: ReadonlySet<string> = new Set<CaseSource>(["example", "required-only", "all-params", "encoding", "forward-compat", "docs", "regression"]);
const MODES: ReadonlySet<string> = new Set<CallMode>(["call", "iterate", "stream", "raw"]);
const WRITES: ReadonlySet<string> = new Set<CaseWrites>(["none", "creates", "mutates", "deletes"]);
const CASE_KEYS = ["id", "operationKey", "specPointer", "source", "tags", "mode", "input", "built", "expect", "respond", "writes", "seed"] as const;

class CaseFileError extends Error {
  constructor(message: string) {
    super(`lockstep.cases.json: ${message}`);
    this.name = "CaseFileError";
  }
}

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");
const isPairs = (value: unknown): boolean => Array.isArray(value) && value.every((row) => Array.isArray(row) && row.length === 2 && typeof row[0] === "string" && typeof row[1] === "string");

function checkCase(value: unknown, at: string): asserts value is WireCase {
  const fail = (what: string): never => {
    throw new CaseFileError(`${at}: ${what}`);
  };
  if (!isRecord(value)) return fail("must be an object");
  for (const key of Object.keys(value)) if (!(CASE_KEYS as readonly string[]).includes(key)) fail(`unknown key "${key}"`);
  for (const key of ["id", "operationKey", "specPointer"] as const) if (typeof value[key] !== "string" || value[key] === "") fail(`${key} must be a non-empty string`);
  if (typeof value.source !== "string" || !SOURCES.has(value.source)) fail(`source "${String(value.source)}" is not a case source`);
  if (!isStrings(value.tags)) fail("tags must be an array of strings");
  if (typeof value.mode !== "string" || !MODES.has(value.mode)) fail(`mode "${String(value.mode)}" is not a call mode`);
  const input = value.input;
  if (!isRecord(input)) return fail("input must be an object");
  for (const key of ["path", "query", "headers", "cookies"] as const) if (!isRecord(input[key])) fail(`input.${key} must be an object`);
  if (!Object.values(input.headers as Record<string, unknown>).every((item) => typeof item === "string")) fail("input.headers values must be strings");
  if (input.mediaType !== undefined && typeof input.mediaType !== "string") fail("input.mediaType must be a string");
  const built = value.built;
  if (!isRecord(built) || !isStrings(built.invented) || !isStrings(built.fromExample) || !isStrings(built.fromPool)) fail("built must hold invented, fromExample and fromPool as arrays of strings");
  const expect = value.expect;
  if (!isRecord(expect) || !isRecord(expect.request) || !isRecord(expect.decoded)) return fail("expect must hold request and decoded");
  const request = expect.request;
  if (typeof request.method !== "string" || typeof request.path !== "string") fail("expect.request needs method and path");
  if (!isPairs(request.query)) fail("expect.request.query must be an array of [name, value] pairs");
  if (!isStrings(request.require) || !isStrings(request.forbid)) fail("expect.request.require and forbid must be arrays of strings");
  if (!isRecord(request.headers)) return fail("expect.request.headers must be an object");
  for (const [name, source] of Object.entries(request.headers)) {
    if (typeof source !== "string") fail(`expect.request.headers.${name} must be a RegExp source`);
    try {
      new RegExp(source as string);
    } catch {
      fail(`expect.request.headers.${name} is not a valid RegExp source`);
    }
  }
  if (typeof request.maxAttempts !== "number" || !Number.isInteger(request.maxAttempts) || request.maxAttempts < 1) fail("expect.request.maxAttempts must be a positive integer");
  if (request.body !== undefined && (!isRecord(request.body) || typeof request.body.mediaType !== "string")) fail("expect.request.body needs a mediaType");
  const kind = (expect.decoded as Record<string, unknown>).kind;
  if (kind !== "wire-projection" && kind !== "exact" && kind !== "subset" && kind !== "items") fail(`expect.decoded.kind "${String(kind)}" is not a matcher`);
  if (kind === "items" && typeof (expect.decoded as Record<string, unknown>).count !== "number") fail("expect.decoded.count must be a number");
  if (expect.mustNotThrow !== undefined && typeof expect.mustNotThrow !== "boolean") fail("expect.mustNotThrow must be a boolean");
  const script = validateScript(value.respond);
  if (!script.ok) fail(`respond is not a script: ${script.errors[0] ?? "invalid"}`);
  if (typeof value.writes !== "string" || !WRITES.has(value.writes)) fail(`writes "${String(value.writes)}" is not one of none, creates, mutates, deletes`);
  if (typeof value.seed !== "number" || !Number.isInteger(value.seed)) fail("seed must be an integer");
}

/** Reads a case file. Throws with the place and the reason on anything that is not `lockstep.cases/v1`. */
export function parseCaseFile(text: string): CaseFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new CaseFileError(`not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(value)) throw new CaseFileError("must be an object");
  if (value.schema !== SCHEMA) throw new CaseFileError(`schema is ${JSON.stringify(value.schema)}, expected "${SCHEMA}"`);
  if (typeof value.contract !== "string" || !/^sha256:[0-9a-f]{64}$/.test(value.contract)) throw new CaseFileError("contract must be a sha256 digest");
  if (!Array.isArray(value.cases)) throw new CaseFileError("cases must be an array");
  if (!Array.isArray(value.skipped)) throw new CaseFileError("skipped must be an array");
  for (const key of Object.keys(value)) if (!["schema", "contract", "cases", "skipped"].includes(key)) throw new CaseFileError(`unknown key "${key}"`);
  const ids = new Set<string>();
  value.cases.forEach((entry, index) => {
    checkCase(entry, `cases[${index}]`);
    if (ids.has(entry.id)) throw new CaseFileError(`cases[${index}]: the id "${entry.id}" is used twice`);
    ids.add(entry.id);
  });
  value.skipped.forEach((entry, index) => {
    if (!isRecord(entry) || typeof entry.operationKey !== "string" || typeof entry.reason !== "string") throw new CaseFileError(`skipped[${index}] must hold operationKey and reason`);
  });
  return value as unknown as CaseFile;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Cases sorted by id, skipped by operation key, keys of a case in one fixed order, 2-space JSON, trailing newline. */
export function formatCaseFile(file: CaseFile): string {
  const cases = [...file.cases].sort((a, b) => byText(a.id, b.id)).map((entry) => {
    const out: Record<string, unknown> = {};
    for (const key of CASE_KEYS) out[key] = entry[key];
    return out;
  });
  const skipped = [...file.skipped].sort((a, b) => byText(a.operationKey, b.operationKey)).map((entry) => ({ operationKey: entry.operationKey, reason: entry.reason }));
  return `${JSON.stringify({ schema: SCHEMA, contract: file.contract, cases, skipped }, null, 2)}\n`;
}

/* --------------------------------------------------------------- regression */

/**
 * A confirmed finding becomes a case: the call is read back out of the recorded request (every
 * parameter and the body, decoded the way a server following the document reads them), the
 * stand-in answer is the recorded response, and the finding's fingerprint is in the id and the
 * tags. Undefined when the record cannot be tied to an operation of the contract.
 */
export function regressionCase(finding: Finding, record: EvidenceRecord, contract: Contract): WireCase | undefined {
  const { request, response } = record.exchange;
  const route = contract.route(request.method, request.path);
  const key = finding.operationKey ?? (route.kind === "match" ? route.value : undefined);
  const operation = key === undefined ? undefined : contract.operation(key as OperationKey);
  if (!operation) return undefined;
  const pathValues = route.kind === "match" && route.value === operation.key ? route.params : {};
  const input: CaseInput = { path: {}, query: {}, headers: {}, cookies: {} };
  for (const param of operation.params) {
    const { decl } = param;
    if (decl.in === "header") {
      const text = headerOf(request, decl.wire);
      if (text !== undefined) input.headers[decl.wire] = text;
      continue;
    }
    const decoded = decodeParam(param, request, pathValues);
    if (!decoded.ok || !decoded.present) continue;
    (decl.in === "path" ? input.path : decl.in === "query" ? input.query : input.cookies)[decl.wire] = decoded.value;
  }
  if (operation.body && request.bodyBytes > 0) {
    const body = decodeBody(operation.body.media, request);
    if (body.ok) {
      input.body = body.value instanceof Uint8Array ? Buffer.from(body.value).toString("latin1") : (body.value as JsonValue);
      if (operation.body.media.length > 1) input.mediaType = body.media.mediaType;
    }
  }
  const basePath = contract.basePaths[0] ?? "";
  let respond: Script;
  if (response) {
    const contentType = headerOf(response, "content-type");
    respond = {
      name: `${operation.key} regression`,
      steps: [{
        id: "answer",
        match: stepMatchOf(operation, basePath),
        respond: [{ status: response.status, ...(contentType !== undefined ? { headers: { "content-type": contentType } } : {}), ...(response.bodyBase64 === "" ? {} : { body: { base64: response.bodyBase64 } }) }],
      }],
    };
  } else {
    const script = caseScript(operation, input, 1, { kind: "none" }, basePath);
    if (!script.ok) return undefined;
    respond = script.value;
  }
  return {
    id: `${operation.key}#regression:${finding.fingerprint}`,
    operationKey: operation.key,
    specPointer: operation.node.pointer,
    source: "regression",
    tags: [`fingerprint:${finding.fingerprint}`, `code:${finding.code}`, `subject:${finding.subject}`],
    mode: "call",
    input,
    built: { invented: [], fromExample: [], fromPool: [] },
    expect: { request: expectedRequest(operation, input, basePath), decoded: { kind: "wire-projection" } },
    respond,
    writes: writesOf(operation),
    seed: 1,
  };
}
