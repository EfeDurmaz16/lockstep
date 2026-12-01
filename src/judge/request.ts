/**
 * The request half of the judge: stages 1 to 5 of DESIGN 4.4 over one recorded request.
 *
 * route, security, headers, query, body, in that order. A stage that fails in a way that makes
 * the later ones meaningless stops them: with no route there is no operation to judge against,
 * and with an unreadable body there is nothing to compare.
 *
 * Pure: the same exchange, contract and context give the same issues. Nothing here reads a clock,
 * a random number, the environment or the network, and no credential value is ever copied into an
 * issue (only the names of where one sits).
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { bodyText, header, type Exchange, type WireRequest } from "../wirekit/exchange.js";
import type { OperationKey } from "../match/key.js";
import { isRecord } from "../source/json.js";
import { decodePointerPart as unescapePart, escapePointerPart as escapePart } from "../source/pointers.js";
import { decodeBody, decodeFormText, decodeParam, multipartValue, queryPairs, undeclaredQueryKeys, wireFormIsOpen } from "../contract/params.js";
import { placementsOf, readSecurity } from "../contract/security.js";
import type { Contract, ContractMedia, ContractOperation, ContractParam, SchemaHandle, SchemaIssue, WirePlacement } from "../contract/types.js";
import type { ExpectedBody, ExpectedPart, ExpectedRequest } from "../cases/types.js";
import type { JudgeContext, JudgeStage, RawIssue, StageState } from "./types.js";

/* ------------------------------------------------------- shared helpers */
/* Not public: response.ts and blame.ts use these so that one rule is written once. */

/** A value as short text for an issue: JSON, cut at `max` characters. Never a whole body. */
export function short(value: unknown, max = 60): string {
  let text: string;
  if (value === undefined) text = "nothing";
  else if (value instanceof Uint8Array) text = `${value.length} bytes`;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

export function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "nothing";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/** Reads an RFC 6901 instance path ("" is the root) out of a decoded value. */
export function valueAt(root: unknown, instancePath: string): { found: boolean; value?: unknown } {
  let current: unknown = root;
  for (const part of instancePath.split("/").slice(1).map(unescapePart)) {
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return { found: false };
      current = current[index];
    } else if (isRecord(current) && Object.hasOwn(current, part)) current = current[part];
    else return { found: false };
  }
  return { found: true, value: current };
}

/** `expected` and `observed` only when they differ; else neither, and the claim names the keyword (row CS-07). */
export function pair(expected: string | undefined, observed: string | undefined): { expected?: string; observed?: string } {
  if (expected === undefined || observed === undefined || expected.trim() === observed.trim()) return {};
  return { expected, observed };
}

/**
 * One failure under anyOf or oneOf comes back as the errors of every branch plus the anyOf or oneOf
 * error itself. Keeps the anyOf or oneOf error and drops what sits at or below its instance path,
 * so one cause is one issue.
 */
export function groupSchemaIssues(issues: readonly SchemaIssue[]): SchemaIssue[] {
  const unions = issues.filter((issue) => issue.keyword === "anyOf" || issue.keyword === "oneOf");
  if (unions.length === 0) return [...issues];
  const covered = (issue: SchemaIssue): boolean =>
    unions.some((union) => union !== issue && (issue.instancePath === union.instancePath || issue.instancePath.startsWith(`${union.instancePath}/`)) && !(issue.keyword === "anyOf" || issue.keyword === "oneOf"));
  const out = issues.filter((issue) => !covered(issue));
  // A union nested under another union's instance path is covered by the outer one.
  return out.filter((issue) => !unions.some((union) => union !== issue && (issue.keyword === "anyOf" || issue.keyword === "oneOf") && issue.instancePath.startsWith(`${union.instancePath}/`)));
}

export interface SchemaWords {
  expected?: string;
  observed?: string;
  /** The property a `required`, `additionalProperties`, readOnly or writeOnly issue is about. */
  name?: string;
  /** The instance path of the value the issue is about ("/total", or the missing property's own path). */
  path: string;
}

/** What a schema issue expected and what was there, in words that are never the same on both sides. */
export function schemaWords(issue: SchemaIssue, root: unknown): SchemaWords {
  const params = issue.params ?? {};
  const at = valueAt(root, issue.instancePath);
  const value = at.value;
  const child = (name: string): string => `${issue.instancePath}/${escapePart(name)}`;
  const text = (key: string): string | undefined => (typeof params[key] === "string" || typeof params[key] === "number" ? String(params[key]) : undefined);
  switch (issue.keyword) {
    case "type":
      return { ...pair(`type ${Array.isArray(params.type) ? params.type.join(" or ") : (text("type") ?? "as declared")}`, `${jsonType(value)} ${short(value, 40)}`), path: issue.instancePath };
    case "enum":
      return { ...pair(`one of ${Array.isArray(params.allowedValues) ? params.allowedValues.map((entry) => short(entry, 20)).join(" | ") : "the declared values"}`, short(value)), path: issue.instancePath };
    case "const":
      return { ...pair(short(params.allowedValue), short(value)), path: issue.instancePath };
    case "required": {
      const name = text("missingProperty") ?? "";
      return { ...pair(`property ${name}`, `no property ${name}`), name, path: child(name) };
    }
    case "additionalProperties": {
      const name = text("additionalProperty") ?? "";
      return { ...pair(`no property ${name}`, `property ${name} = ${short(isRecord(value) ? value[name] : undefined, 40)}`), name, path: child(name) };
    }
    case "readOnly":
    case "writeOnly": {
      const name = text("property") ?? "";
      const inside = isRecord(value) && Object.hasOwn(value, name);
      return { ...pair(`no ${issue.keyword} property ${name}`, `property ${name} is sent`), name, path: inside ? child(name) : issue.instancePath };
    }
    case "maxLength":
    case "minLength":
      return { ...pair(`${issue.keyword} ${text("limit") ?? ""}`.trim(), `length ${typeof value === "string" ? [...value].length : jsonType(value)}`), path: issue.instancePath };
    case "maxItems":
    case "minItems":
      return { ...pair(`${issue.keyword} ${text("limit") ?? ""}`.trim(), `${Array.isArray(value) ? value.length : 0} items`), path: issue.instancePath };
    case "maxProperties":
    case "minProperties":
      return { ...pair(`${issue.keyword} ${text("limit") ?? ""}`.trim(), `${isRecord(value) ? Object.keys(value).length : 0} properties`), path: issue.instancePath };
    case "maximum":
    case "minimum":
    case "exclusiveMaximum":
    case "exclusiveMinimum":
      return { ...pair(`${issue.keyword} ${text("limit") ?? ""}`.trim(), short(value)), path: issue.instancePath };
    case "multipleOf":
      return { ...pair(`a multiple of ${text("multipleOf") ?? ""}`.trim(), short(value)), path: issue.instancePath };
    case "format":
      return { ...pair(`format ${text("format") ?? ""}`.trim(), short(value)), path: issue.instancePath };
    case "pattern":
      return { ...pair(`pattern ${short(params.pattern, 40)}`, short(value)), path: issue.instancePath };
    case "anyOf":
    case "oneOf":
      return { ...pair(`a value that matches ${issue.keyword === "oneOf" ? "exactly one" : "one"} of the declared alternatives`, short(value)), path: issue.instancePath };
    default:
      return { ...pair(`${issue.keyword}: ${issue.message}`, short(value)), path: issue.instancePath };
  }
}

/** Scalars the wire carries as text compare equal to the typed value they came from ("10" and 10). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isDeepStrictEqual(a, b)) return true;
  const scalar = (value: unknown): value is string | number | boolean => typeof value === "string" || typeof value === "number" || typeof value === "boolean";
  return scalar(a) && scalar(b) && String(a) === String(b);
}

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|[+-]\d{2}:?\d{2})$/;

/**
 * Two texts of one instant, as RFC 3339 (and so OpenAPI's date-time) allows: `...:00.000Z`, `...:00Z` and
 * `...:00+00:00` are one value. A text without an offset is a local time and only equals itself.
 */
export function sameInstant(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const read = (text: string): { seconds: number; fraction: string } | undefined => {
    const match = INSTANT.exec(text);
    if (!match) return undefined;
    const [, year, month, day, hour, minute, second, fraction = "", zone] = match;
    const offset = /^[Zz]$/.test(zone!) ? 0 : (zone!.startsWith("-") ? -1 : 1) * (Number(zone!.slice(1, 3)) * 60 + Number(zone!.slice(-2)));
    const utc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
    return Number.isNaN(utc) ? undefined : { seconds: utc / 1000 - offset * 60, fraction: fraction.replace(/0+$/, "") };
  };
  const left = read(a);
  const right = read(b);
  return left !== undefined && right !== undefined && left.seconds === right.seconds && left.fraction === right.fraction;
}

/** Equal once every scalar is read as text: what a query or a form can carry. */
function sameText(a: unknown, b: unknown): boolean {
  const text = (value: unknown): unknown => (Array.isArray(value) ? value.map(text) : isRecord(value) ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)).map(([name, item]) => [name, text(item)])) : value === null || value === undefined ? value : String(value));
  return isDeepStrictEqual(text(a), text(b));
}

const SLOT = { query: "query", path: "path", header: "headers", cookie: "cookies" } as const;

/** The `format` of a declared query parameter's schema, by wire name. */
function formatOf(op: ContractOperation, wire: string): unknown {
  const param = op.params.find((one) => one.decl.in === "query" && one.decl.wire === wire);
  return param ? param.schema.node().format : undefined;
}

/* --------------------------------------------------------------- result */

export type RequestStage = Extract<JudgeStage, "route" | "security" | "headers" | "query" | "body">;

export interface RequestJudgement {
  /** The operation the request was judged as; absent when the route stage stopped. */
  operation?: ContractOperation;
  issues: RawIssue[];
  stages: Record<RequestStage, StageState>;
}

const MAX_INTENT_ISSUES = 25;

/** A fixed-order list of the places a credential may sit for this operation, so they are never called undeclared. */
function credentialPlacements(operation: ContractOperation): WirePlacement[] {
  return operation.security.flatMap((alternative) => placementsOf(alternative));
}

function inputValue(ctx: JudgeContext, slot: (typeof SLOT)[keyof typeof SLOT], wire: string): { found: boolean; value?: unknown } {
  const bag = (ctx.call.input as unknown as Record<string, unknown>)[slot];
  if (!isRecord(bag)) return { found: false };
  if (Object.hasOwn(bag, wire)) return { found: true, value: bag[wire] };
  if (slot !== "headers") return { found: false };
  const lower = wire.toLowerCase();
  const key = Object.keys(bag).find((name) => name.toLowerCase() === lower);
  return key === undefined ? { found: false } : { found: true, value: bag[key] };
}

/**
 * Which operation the call asked for, when it names one. A docs fence is keyed by file and line,
 * not by an operation, so it asks for none and the route decides.
 */
function askedOperation(contract: Contract, ctx: JudgeContext): ContractOperation | undefined {
  return contract.operation(ctx.call.operationKey as OperationKey);
}

export function judgeRequest(exchange: Exchange, contract: Contract, ctx: JudgeContext): RequestJudgement {
  const request = exchange.request;
  const stages: Record<RequestStage, StageState> = { route: "pass", security: "skipped", headers: "skipped", query: "skipped", body: "skipped" };
  const issues: RawIssue[] = [];
  const asked = askedOperation(contract, ctx);
  const status = exchange.response?.status;
  const line = `${request.method.toUpperCase()} ${request.path}`;

  /* ---- 1 route */
  const match = contract.route(request.method, request.path);
  const stop = (issue: Omit<RawIssue, "stage" | "side" | "operationKey" | "exchange">): RequestJudgement => {
    issues.push({ ...issue, stage: "route", side: "request", operationKey: asked?.key ?? ctx.call.operationKey, exchange: exchange.seq, wireEqualsInput: false, ...(status !== undefined ? { responseStatus: status } : {}) });
    stages.route = "fail";
    return { issues, stages };
  };
  if (match.kind === "none") {
    return stop({ code: "LS-REQ-ROUTE", kind: "wrong-route", at: { in: "route", name: request.path }, ...pair(asked ? asked.key : "a path the spec declares", line) });
  }
  if (match.kind === "wrong-method") {
    return stop({
      code: "LS-REQ-METHOD",
      kind: "wrong-method",
      at: { in: "route", name: match.template },
      ...pair(asked && asked.node.route.path === match.template ? `${asked.node.route.method.toUpperCase()} ${match.template}` : `${match.allowed.join(" or ")} ${match.template}`, `${request.method.toUpperCase()} ${match.template}`),
    });
  }
  let operation = contract.operation(match.value);
  if (!operation) return stop({ code: "LS-REQ-ROUTE", kind: "wrong-route", at: { in: "route", name: request.path }, ...pair("a path the spec declares", line) });
  if (asked && asked.key !== operation.key) {
    // Two operations can share a route, and the route table returns the first: a query-literal twin
    // (same template), or two templates of one shape whose holes have other names
    // ("/apps/{id}/permissions" and "/apps/{app_id}/permissions", which Whop declares).
    const shape = (template: string): string => template.replace(/\{[^}]*\}/g, "{}");
    const twin = shape(asked.node.route.path) === shape(operation.node.route.path) && asked.node.route.method.toUpperCase() === operation.node.route.method.toUpperCase();
    if (!twin) return stop({ code: "LS-REQ-OPERATION", kind: "wrong-operation", at: { in: "route", name: match.template }, ...pair(asked.key, operation.key) });
    operation = asked;
  }
  const op = operation;
  // The values were read under the matched template's hole names; the operation's own names take them by position.
  const holes = (template: string): string[] => [...template.matchAll(/\{([^}]+)\}/g)].map((found) => found[1]!);
  const matchedHoles = holes(match.template);
  const pathValues: Record<string, string> =
    match.template === op.node.route.path
      ? match.params
      : Object.fromEntries(holes(op.node.route.path).flatMap((name, index) => (matchedHoles[index] !== undefined && match.params[matchedHoles[index]] !== undefined ? [[name, match.params[matchedHoles[index]]!]] : [])));
  const push = (stage: RequestStage, issue: Omit<RawIssue, "stage" | "side" | "operationKey" | "exchange">): void => {
    issues.push({ ...issue, stage, side: "request", operationKey: op.key, exchange: exchange.seq, ...(status !== undefined ? { responseStatus: status } : {}) });
    stages[stage] = "fail";
  };
  /** An advisory note that a value was read in a spelling the spec leaves open: shown, never a failed stage. */
  const spelled = (stage: RequestStage, at: RawIssue["at"], spellings: readonly string[]): void => {
    issues.push({ code: "LS-REQ-TEXT-SPELLING", kind: "text-spelling", at, ...pair("a spelling the spec fixes", spellings.join("; ")), wireEqualsInput: true, stage, side: "request", operationKey: op.key, exchange: exchange.seq, ...(status !== undefined ? { responseStatus: status } : {}) });
  };
  const expect: ExpectedRequest | undefined = ctx.case && ctx.case.operationKey === op.key ? ctx.case.expect.request : undefined;
  const credentials = credentialPlacements(op);
  const secretHeaders = new Set(["authorization", "cookie", "proxy-authorization", ...credentials.filter((entry) => entry.in === "header").map((entry) => entry.name.toLowerCase())]);
  /** Names a stage already reported, so the intent check does not report the same cause again. */
  const flagged = new Set<string>();

  /* ---- 2 security */
  if (ctx.withoutCredential) stages.security = "skipped";
  else if (op.security.length === 0) stages.security = "not-applicable";
  else {
    stages.security = "pass";
    const reading = readSecurity(op, request);
    if (!reading.satisfied) {
      const where = (placement: WirePlacement): string => `${placement.in} ${placement.name}${placement.scheme ? ` (${placement.scheme})` : ""}`;
      for (const { expected, found } of reading.misplaced) {
        push("security", { code: "LS-REQ-AUTH-PLACEMENT", kind: "auth-placement", at: { in: expected.in, name: expected.name }, ...pair(`a credential in ${where(expected)}`, `a credential in ${where(found)}`), wireEqualsInput: false });
      }
      for (const expected of reading.missing) {
        push("security", { code: "LS-REQ-AUTH-MISSING", kind: "auth-missing", at: { in: expected.in, name: expected.name }, ...pair(`a credential in ${where(expected)}`, "no credential"), wireEqualsInput: false });
      }
    }
  }

  /** Query parameters compared by decoded value (lower case wire names): no pair-by-pair intent check for them. */
  const looseQuery = new Set<string>();

  /* ---- shared by headers and query: one declared parameter */
  const judgeParam = (param: ContractParam, stage: "headers" | "query"): void => {
    const location = param.decl.in;
    const wire = param.decl.wire;
    const slot = SLOT[location];
    const pointer = `/${slot}/${escapePart(wire)}`;
    const key = `${location}:${wire.toLowerCase()}`;
    const given = inputValue(ctx, slot, wire);
    const headerLike = location === "header" || location === "cookie";
    if (location === "query" && wireFormIsOpen(param)) looseQuery.add(wire.toLowerCase());
    const decoded = decodeParam(param, request, pathValues);
    if (!decoded.ok) {
      flagged.add(key);
      const style = `${param.decl.style.style}${param.decl.style.explode ? " exploded" : ""}`;
      push(stage, {
        code: headerLike ? "LS-REQ-HEADER-SCHEMA" : location === "query" ? "LS-REQ-QUERY-STYLE" : "LS-REQ-PARAM-SCHEMA",
        kind: headerLike ? "header-schema" : location === "query" ? "query-style" : "param-schema",
        at: { in: location, name: wire, pointer },
        schemaPointer: param.decl.pointer,
        keyword: decoded.reason === "style" ? "style" : "malformed",
        ...pair(`${wire} in ${style} style`, short(decoded.detail, 120)),
        wireEqualsInput: false,
      });
      return;
    }
    if (decoded.spellings) spelled(stage, { in: location, name: wire, pointer }, decoded.spellings);
    if (!decoded.present) {
      const dropped = location === "query" && wireFormIsOpen(param) && given.found && asked?.key === op.key && Array.isArray(given.value) && given.value.length > 0;
      if (!param.decl.required && !dropped) return;
      flagged.add(key);
      push(stage, {
        code: headerLike ? "LS-REQ-HEADER-MISSING" : "LS-REQ-PARAM-MISSING",
        kind: headerLike ? "header-missing" : "param-missing",
        at: { in: location, name: wire, pointer },
        schemaPointer: param.decl.pointer,
        keyword: "required",
        ...pair(`${location} parameter ${wire}`, `no ${location} parameter ${wire}`),
        wireEqualsInput: !given.found,
      });
      return;
    }
    // A secret header is judged for presence only: its value is never validated or quoted.
    if (location === "header" && secretHeaders.has(wire.toLowerCase())) return;
    for (const found of groupSchemaIssues(param.schema.validate(decoded.value, "request"))) {
      flagged.add(key);
      const words = schemaWords(found, decoded.value);
      const mine = valueAt(decoded.value, words.path);
      const theirs = given.found ? valueAt(given.value, words.path) : { found: false };
      push(stage, {
        code: headerLike ? "LS-REQ-HEADER-SCHEMA" : "LS-REQ-PARAM-SCHEMA",
        kind: headerLike ? "header-schema" : "param-schema",
        at: { in: location, name: wire, pointer: `${pointer}${words.path}` },
        schemaPointer: found.schemaPointer,
        keyword: found.keyword,
        ...(words.expected !== undefined ? { expected: words.expected, observed: words.observed } : {}),
        wireEqualsInput: given.found && mine.found === theirs.found && (!mine.found || sameValue(mine.value, theirs.value)),
      });
    }
    // A parameter whose wire spelling the document leaves open (a deepObject array) is compared by value.
    if (location === "query" && wireFormIsOpen(param)) {
      if (!flagged.has(key) && given.found && asked?.key === op.key && !sameText(decoded.value, given.value)) {
        flagged.add(key);
        push(stage, { code: "LS-REQ-QUERY-VALUE", kind: "query-value", at: { in: "query", name: wire, pointer }, schemaPointer: param.decl.pointer, ...pair(short(given.value, 100), short(decoded.value, 100)), wireEqualsInput: false });
      }
    }
    // Intent: a path value that passes its schema and is not the one the call was given addresses
    // another record. Only scalars are compared (an id), and only when the call names this operation.
    const scalar = (value: unknown): boolean => typeof value === "string" || typeof value === "number" || typeof value === "boolean";
    if (location === "path" && !flagged.has(key) && given.found && asked?.key === op.key && scalar(given.value) && scalar(decoded.value) && !sameValue(decoded.value, given.value)) {
      flagged.add(key);
      push(stage, {
        code: "LS-REQ-PATH-VALUE",
        kind: "path-value",
        at: { in: "path", name: wire, pointer },
        schemaPointer: param.decl.pointer,
        ...pair(`${wire} = ${short(String(given.value), 80)}`, `${wire} = ${short(String(decoded.value), 80)}`),
        wireEqualsInput: false,
      });
    }
  };

  /* ---- 3 headers */
  stages.headers = "pass";
  for (const param of op.params) if (param.decl.in === "header" || param.decl.in === "cookie") judgeParam(param, "headers");
  const hasBody = request.bodyBytes > 0;
  const method = request.method.toUpperCase();
  let contentTypeFailed = false;
  if (hasBody && !op.body && (method === "GET" || method === "HEAD" || method === "DELETE")) {
    push("headers", { code: "LS-REQ-BODY-UNDECLARED", kind: "body-undeclared", at: { in: "body" }, ...pair("no request body", `${request.bodyBytes} body bytes`), wireEqualsInput: ctx.call.input.body !== undefined });
  }
  let decodedBody: ReturnType<typeof decodeBody> | undefined;
  if (hasBody && op.body) {
    decodedBody = decodeBody(op.body.media, request);
    if (!decodedBody.ok && decodedBody.reason !== "malformed") {
      contentTypeFailed = true;
      flagged.add("header:content-type");
      const declared = op.body.media.map((media) => media.mediaType).join(" or ") || "no media type";
      push("headers", {
        code: "LS-REQ-CONTENT-TYPE",
        kind: "request-content-type",
        at: { in: "content-type", name: "content-type" },
        schemaPointer: op.body.media[0]?.pointer ?? op.node.pointer,
        ...pair(declared, header(request, "content-type")?.trim() || "no Content-Type header"),
        wireEqualsInput: false,
      });
    }
  }
  for (const [name, source] of Object.entries(expect?.headers ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const lower = name.toLowerCase();
    if (flagged.has(`header:${lower}`)) continue;
    const value = header(request, lower);
    if (lower === "content-type" && !hasBody) continue;
    let matches = true;
    try {
      matches = value !== undefined && new RegExp(source).test(value);
    } catch {
      continue;
    }
    if (matches) continue;
    flagged.add(`header:${lower}`);
    const secret = secretHeaders.has(lower);
    if (value === undefined) {
      push("headers", { code: "LS-REQ-HEADER-MISSING", kind: "header-missing", at: { in: "header", name: lower, pointer: `/headers/${escapePart(lower)}` }, ...pair(`header ${lower}`, `no header ${lower}`), wireEqualsInput: false });
    } else if (lower === "content-type") {
      push("headers", { code: "LS-REQ-CONTENT-TYPE", kind: "request-content-type", at: { in: "content-type", name: lower }, ...pair(`content-type matching ${short(source, 60)}`, value), wireEqualsInput: false });
    } else {
      push("headers", { code: "LS-REQ-HEADER-SCHEMA", kind: "header-schema", at: { in: "header", name: lower, pointer: `/headers/${escapePart(lower)}` }, keyword: "pattern", ...pair(`${lower} matching ${short(source, 60)}`, secret ? "another value" : short(value)), wireEqualsInput: false });
    }
  }
  const names = (prefix: string, list: readonly string[] | undefined): string[] => (list ?? []).filter((entry) => entry.startsWith(prefix)).map((entry) => entry.slice(prefix.length));
  for (const name of names("header:", expect?.require)) {
    const lower = name.toLowerCase();
    if (flagged.has(`header:${lower}`) || header(request, lower) !== undefined) continue;
    // A request with no body has no content type to state: the body stage owns that one cause.
    if (lower === "content-type" && !hasBody) continue;
    flagged.add(`header:${lower}`);
    push("headers", { code: "LS-REQ-HEADER-MISSING", kind: "header-missing", at: { in: "header", name: lower, pointer: `/headers/${escapePart(lower)}` }, ...pair(`header ${lower}`, `no header ${lower}`), wireEqualsInput: false });
  }
  for (const name of names("header:", expect?.forbid)) {
    const lower = name.toLowerCase();
    if (flagged.has(`header:${lower}`) || header(request, lower) === undefined) continue;
    flagged.add(`header:${lower}`);
    push("headers", { code: "LS-REQ-HEADER-SCHEMA", kind: "header-schema", at: { in: "header", name: lower, pointer: `/headers/${escapePart(lower)}` }, keyword: "forbid", ...pair(`no header ${lower}`, `header ${lower} is sent`), wireEqualsInput: false });
  }

  /* ---- 4 query (and the path parameters, which the same decoder reads) */
  stages.query = "pass";
  for (const param of op.params) if (param.decl.in === "query" || param.decl.in === "path") judgeParam(param, "query");
  const observed = queryPairs(request.query);
  const credentialQuery = new Set(credentials.filter((entry) => entry.in === "query").map((entry) => entry.name));
  // An iterate call sends the first page as the input says and every later page with the pager's own
  // key (or by following the URL the API gave): that key is the pager's to set, not the input's.
  const pager = ctx.call.mode === "iterate" ? op.node.pagination?.value.scheme : undefined;
  const followsUrl = pager?.kind === "linkHeader" || pager?.kind === "nextUrl";
  if (pager && "in" in pager && pager.in.in === "query") flagged.add(`query:${pager.in.name.toLowerCase()}`);
  const undeclared = followsUrl ? [] : undeclaredQueryKeys(op.params, request).filter((name) => !credentialQuery.has(name));
  const inputQuery = isRecord(ctx.call.input.query) ? ctx.call.input.query : {};
  for (const name of undeclared) {
    flagged.add(`query:${name.toLowerCase()}`);
    push("query", {
      code: "LS-REQ-QUERY-UNDECLARED",
      kind: "query-undeclared",
      at: { in: "query", name, pointer: `/query/${escapePart(name)}` },
      ...pair("only declared query parameters", `query key ${name}`),
      wireEqualsInput: Object.hasOwn(inputQuery, name) || Object.hasOwn(inputQuery, name.split("[")[0]!),
    });
  }
  /** The declared parameter a query key belongs to: its own name, or the name in front of "[" for deepObject. */
  const owner = (name: string): string => name.split("[")[0]!.toLowerCase();
  const isFlagged = (name: string): boolean => flagged.has(`query:${name.toLowerCase()}`) || flagged.has(`query:${owner(name)}`) || looseQuery.has(owner(name));
  if (expect && !followsUrl) {
    for (const name of names("query:", expect.require)) {
      if (isFlagged(name) || observed.some(([key]) => key === name || key.startsWith(`${name}[`))) continue;
      flagged.add(`query:${name.toLowerCase()}`);
      push("query", { code: "LS-REQ-PARAM-MISSING", kind: "param-missing", at: { in: "query", name, pointer: `/query/${escapePart(name)}` }, keyword: "required", ...pair(`query parameter ${name}`, `no query parameter ${name}`), wireEqualsInput: false });
    }
    for (const name of names("query:", expect.forbid)) {
      if (isFlagged(name) || !observed.some(([key]) => key === name)) continue;
      flagged.add(`query:${name.toLowerCase()}`);
      push("query", { code: "LS-REQ-QUERY-VALUE", kind: "query-value", at: { in: "query", name, pointer: `/query/${escapePart(owner(name))}` }, keyword: "forbid", ...pair(`no query key ${name}`, `query key ${name} is sent`), wireEqualsInput: false });
    }
    // Exact intent: the multiset of pairs the contract's styles give for the input, against the wire.
    const wanted = queryPairs(expect.query.map(([name, value]) => `${name}=${value}`).join("&"));
    const byName = (pairs: ReadonlyArray<[string, string]>): Map<string, string[]> => {
      const out = new Map<string, string[]>();
      for (const [name, value] of pairs) out.set(name, [...(out.get(name) ?? []), value]);
      for (const values of out.values()) values.sort();
      return out;
    };
    const want = byName(wanted);
    const got = byName(observed.filter(([name]) => !credentialQuery.has(name) && !undeclared.includes(name)));
    for (const name of [...new Set([...want.keys(), ...got.keys()])].sort()) {
      if (isFlagged(name)) continue;
      const a = want.get(name) ?? [];
      const b = got.get(name) ?? [];
      if (isDeepStrictEqual(a, b)) continue;
      // A date-time parameter written as another text of the same instant is the same value.
      if (a.length === 1 && b.length === 1 && formatOf(op, name) === "date-time" && sameInstant(a[0], b[0])) continue;
      flagged.add(`query:${name.toLowerCase()}`);
      const show = (values: string[]): string => (values.length ? values.map((value) => `${name}=${value}`).join("&") : `no ${name}`);
      push("query", { code: "LS-REQ-QUERY-VALUE", kind: "query-value", at: { in: "query", name, pointer: `/query/${escapePart(owner(name) === name.toLowerCase() ? name : name.split("[")[0]!)}` }, ...pair(short(show(a), 100), short(show(b), 100)), wireEqualsInput: false });
    }
  }

  /* ---- 5 body */
  const expectedBody: ExpectedBody | undefined = expect?.body ?? (expect === undefined && asked?.key === op.key && ctx.call.input.body !== undefined && hasJsonMedia(op) ? { mediaType: "application/json", json: ctx.call.input.body as ExpectedBody["json"] } : undefined);
  if (!op.body) stages.body = "not-applicable";
  else if (contentTypeFailed) stages.body = "skipped";
  else if (!hasBody && emptyForm(op, expectedBody, ctx.call.input.body)) {
    // An urlencoded body with no field is zero bytes: there is nothing a client could have sent.
    stages.body = "pass";
  } else if (!hasBody) {
    // Two causes only: the spec requires a body, or the call was given content that never left.
    // An optional body the call left empty (`{}`) and the subject did not send is not a fault.
    if (op.body.required) {
      push("body", { code: "LS-REQ-BODY-MISSING", kind: "body-missing", at: { in: "body", pointer: "/body" }, schemaPointer: op.body.media[0]?.pointer ?? op.node.pointer, keyword: "required", ...pair("a request body", "no body"), wireEqualsInput: ctx.call.input.body === undefined });
    } else if (expectedBody !== undefined && !emptyBody(expectedBody)) {
      push("body", { code: "LS-REQ-BODY-MISSING", kind: "body-missing", at: { in: "body", pointer: "/body" }, schemaPointer: op.body.media[0]?.pointer ?? op.node.pointer, ...pair("the body the call was given (the spec makes it optional)", "no body"), wireEqualsInput: false });
    } else stages.body = "not-applicable";
  } else if (decodedBody && !decodedBody.ok) {
    push("body", { code: "LS-REQ-BODY-MALFORMED", kind: "body-malformed", at: { in: "body", pointer: "/body" }, keyword: "malformed", ...pair(`a readable ${header(request, "content-type")?.split(";")[0]?.trim() ?? "declared"} body`, short(decodedBody.detail, 120)), wireEqualsInput: false });
  } else if (decodedBody && decodedBody.ok) {
    stages.body = "pass";
    if (decodedBody.spellings) spelled("body", { in: "body", pointer: "/body" }, decodedBody.spellings);
    const media = decodedBody.media;
    const value = decodedBody.value;
    const schemaFlagged = new Set<string>();
    if (media.schema && (media.kind === "json" || media.kind === "form" || media.kind === "multipart" || (media.kind === "other" && !(value instanceof Uint8Array) && typeof value !== "string"))) {
      for (const found of groupSchemaIssues(media.schema.validate(value, "request"))) {
        const words = schemaWords(found, value);
        schemaFlagged.add(words.path);
        const readOnly = found.keyword === "readOnly";
        const mine = valueAt(value, words.path);
        const theirs = ctx.call.input.body === undefined ? { found: false } : valueAt(ctx.call.input.body, words.path);
        push("body", {
          code: readOnly ? "LS-REQ-READONLY-SENT" : "LS-REQ-BODY-SCHEMA",
          kind: readOnly ? "readonly-sent" : "body-schema",
          at: { in: "body", ...(words.name !== undefined ? { name: words.name } : {}), pointer: `/body${words.path}` },
          schemaPointer: found.schemaPointer,
          keyword: found.keyword,
          ...(words.expected !== undefined ? { expected: words.expected, observed: words.observed } : {}),
          // A JSON body carries types: "1200" is not 1200. A form or multipart body carries text only.
          wireEqualsInput: ctx.call.input.body !== undefined && mine.found === theirs.found && (!mine.found || (media.kind === "json" ? isDeepStrictEqual(mine.value, theirs.value) : sameValue(mine.value, theirs.value))),
        });
      }
    }
    // One cause, one finding: a field the schema stage already named ("True" where a boolean is declared)
    // is not reported a second time as a changed field.
    const named = (pointer: string | undefined): boolean => {
      if (pointer === undefined) return false;
      const path = pointer.startsWith("/body") ? pointer.slice("/body".length) : pointer;
      for (const flaggedPath of schemaFlagged) if (flaggedPath === path || flaggedPath.startsWith(`${path}/`) || (flaggedPath !== "" && path.startsWith(`${flaggedPath}/`))) return true;
      return false;
    };
    if (expectedBody) bodyIntent(expectedBody, media, value, request, ctx, (issue) => { if (!named(issue.at.pointer)) push("body", issue); });
  }

  return { operation: op, issues, stages };
}

/** The body to send is an urlencoded form with no field: the case expects no pair, or the input is `{}` and the operation takes only forms. */
function emptyForm(operation: ContractOperation, expected: ExpectedBody | undefined, input: unknown): boolean {
  if (expected !== undefined) return expected.form !== undefined && expected.form.length === 0;
  const media = operation.body?.media ?? [];
  return media.length > 0 && media.every((entry) => entry.kind === "form") && isRecord(input) && Object.keys(input).length === 0;
}

/** The expected body carries nothing: no JSON member, no form pair, no part. */
function emptyBody(expected: ExpectedBody): boolean {
  if (expected.sha256 !== undefined) return false;
  if (expected.parts !== undefined) return expected.parts.length === 0;
  if (expected.form !== undefined) return expected.form.length === 0;
  const json = expected.json;
  return json === undefined || json === null || (Array.isArray(json) ? json.length === 0 : isRecord(json) && Object.keys(json).length === 0);
}

function hasJsonMedia(operation: ContractOperation): boolean {
  return operation.body?.media.some((media) => media.kind === "json") ?? false;
}

/* --------------------------------------------------------- body intent */

type Emit = (issue: Omit<RawIssue, "stage" | "side" | "operationKey" | "exchange">) => void;

/** The schema of one property, looked for in `properties` and one level of allOf, anyOf and oneOf. */
function propertySchema(handle: SchemaHandle | undefined, node: Readonly<Record<string, unknown>> | undefined, name: string): Readonly<Record<string, unknown>> | undefined {
  if (!handle || !node) return undefined;
  const own = isRecord(node.properties) ? node.properties[name] : undefined;
  if (own !== undefined) return handle.deref(own);
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    const branches = node[keyword];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      const inner = handle.deref(branch);
      const found = isRecord(inner.properties) ? inner.properties[name] : undefined;
      if (found !== undefined) return handle.deref(found);
    }
  }
  return undefined;
}

/**
 * Every field of the input is on the wire with the same value, and nothing else is, except a
 * default the spec declares for the added field (DESIGN 4.4, stage 5).
 */
function diffJson(expected: unknown, observed: unknown, path: string, handle: SchemaHandle | undefined, node: Readonly<Record<string, unknown>> | undefined, complete: boolean, emit: Emit, count: { n: number }): void {
  if (count.n >= MAX_INTENT_ISSUES) return;
  if (isRecord(expected) && isRecord(observed)) {
    for (const name of Object.keys(expected).sort()) {
      const at = `${path}/${escapePart(name)}`;
      if (!Object.hasOwn(observed, name)) {
        if (!complete) continue;
        count.n += 1;
        emit({ code: "LS-REQ-BODY-FIELD-DROPPED", kind: "body-field-dropped", at: { in: "body", name, pointer: `/body${at}` }, ...pair(`${name} = ${short(expected[name], 40)}`, `no property ${name}`), wireEqualsInput: false });
        continue;
      }
      diffJson(expected[name], observed[name], at, handle, propertySchema(handle, node, name), complete, emit, count);
    }
    for (const name of Object.keys(observed).sort()) {
      if (Object.hasOwn(expected, name)) continue;
      const schema = propertySchema(handle, node, name);
      if (schema && Object.hasOwn(schema, "default") && isDeepStrictEqual(schema.default, observed[name])) continue;
      count.n += 1;
      emit({ code: "LS-REQ-BODY-FIELD-ADDED", kind: "body-field-added", at: { in: "body", name, pointer: `/body${path}/${escapePart(name)}` }, ...pair(`no property ${name}`, `${name} = ${short(observed[name], 40)}`), wireEqualsInput: false });
    }
    return;
  }
  if (Array.isArray(expected) && Array.isArray(observed) && expected.length === observed.length) {
    const items = handle && node ? handle.deref(node.items) : undefined;
    expected.forEach((entry, index) => diffJson(entry, observed[index], `${path}/${index}`, handle, items, complete, emit, count));
    return;
  }
  if (isDeepStrictEqual(expected, observed)) return;
  if (node?.format === "date-time" && sameInstant(expected, observed)) return;
  count.n += 1;
  const name = path === "" ? undefined : unescapePart(path.split("/").pop()!);
  emit({ code: "LS-REQ-BODY-FIELD-CHANGED", kind: "body-field-changed", at: { in: "body", ...(name !== undefined ? { name } : {}), pointer: `/body${path}` }, ...pair(short(expected), short(observed)), wireEqualsInput: false });
}

/** Removes, at any depth, an empty object or list `sent` does not hold: bracket-named parts cannot spell one. */
function dropUnsendable(wanted: Record<string, unknown>, sent: unknown): void {
  for (const [name, item] of Object.entries(wanted)) {
    const there = isRecord(sent) && Object.hasOwn(sent, name);
    if (!there && ((isRecord(item) && Object.keys(item).length === 0) || (Array.isArray(item) && item.length === 0))) delete wanted[name];
    else if (there && isRecord(item)) dropUnsendable(item, (sent as Record<string, unknown>)[name]);
  }
}

function bodyIntent(expected: ExpectedBody, media: ContractMedia, value: unknown, request: WireRequest, ctx: JudgeContext, emit: Emit): void {
  const complete = ctx.subject.capabilities.bodyComplete;
  const count = { n: 0 };
  if (expected.json !== undefined) {
    if (media.kind !== "json" && !(media.kind === "other" && typeof value === "object")) return;
    diffJson(expected.json, value, "", media.schema, media.schema?.node(), complete, emit, count);
    return;
  }
  if (expected.form) {
    const sorted = (pairs: ReadonlyArray<readonly [string, string]>): Map<string, string[]> => {
      const out = new Map<string, string[]>();
      for (const [name, text] of pairs) out.set(name, [...(out.get(name) ?? []), text]);
      for (const values of out.values()) values.sort();
      return out;
    };
    // A declared form media: both sides are read by the same decoder, so a[0]=x, a[]=x and a=x are one value.
    if (media.kind === "form" && isRecord(value)) {
      let wanted: unknown;
      try {
        wanted = decodeFormText(media, expected.form.map(([name, text]) => `${name}=${text}`).join("&"));
      } catch {
        wanted = undefined;
      }
      if (isRecord(wanted)) {
        diffJson(wanted, value, "", media.schema, media.schema?.node(), complete, emit, count);
        return;
      }
    }
    const want = sorted(queryPairs(expected.form.map(([name, text]) => `${name}=${text}`).join("&")));
    const got = sorted(queryPairs(bodyText(request)));
    for (const name of [...new Set([...want.keys(), ...got.keys()])].sort()) {
      if (count.n >= MAX_INTENT_ISSUES) return;
      const a = want.get(name);
      const b = got.get(name);
      if (isDeepStrictEqual(a, b)) continue;
      const pointer = `/body/${escapePart(name.split("[")[0]!)}`;
      if (b === undefined) {
        if (!complete) continue;
        count.n += 1;
        emit({ code: "LS-REQ-BODY-FIELD-DROPPED", kind: "body-field-dropped", at: { in: "body", name, pointer }, ...pair(`${name}=${short(a!.join(","), 40)}`, `no field ${name}`), wireEqualsInput: false });
      } else if (a === undefined) {
        count.n += 1;
        emit({ code: "LS-REQ-BODY-FIELD-ADDED", kind: "body-field-added", at: { in: "body", name, pointer }, ...pair(`no field ${name}`, `${name}=${short(b.join(","), 40)}`), wireEqualsInput: false });
      } else {
        count.n += 1;
        emit({ code: "LS-REQ-BODY-FIELD-CHANGED", kind: "body-field-changed", at: { in: "body", name, pointer }, ...pair(`${name}=${short(a.join(","), 40)}`, `${name}=${short(b.join(","), 40)}`), wireEqualsInput: false });
      }
    }
    return;
  }
  if (expected.parts) {
    const fields = isRecord(value) ? value : {};
    // The text parts are read by the decoder that read the wire, so an array part, a JSON part and
    // bracket-named parts compare as the values they carry. File parts are compared by their bytes.
    const textParts = expected.parts.filter((part) => part.text !== undefined && part.filename === undefined);
    const wanted = media.kind === "multipart" ? multipartValue(media, textParts.map((part) => ({ name: part.name, text: part.text!, ...(part.contentType !== undefined ? { contentType: part.contentType } : {}) }))) : undefined;
    let byBytes: readonly ExpectedPart[] = expected.parts;
    if (wanted) {
      const files = new Set(expected.parts.filter((part) => !textParts.includes(part)).map((part) => part.name));
      const sent = Object.fromEntries(Object.entries(fields).filter(([name]) => !files.has(name)));
      // An empty object or list has no bracket-named part: a subject that writes members as parts
      // can only leave it out, which says the same value.
      dropUnsendable(wanted, sent);
      diffJson(wanted, sent, "", media.schema, media.schema?.node(), complete, emit, count);
      byBytes = expected.parts.filter((part) => !textParts.includes(part));
    }
    for (const part of byBytes) {
      if (count.n >= MAX_INTENT_ISSUES) return;
      const pointer = `/body/${escapePart(part.name)}`;
      if (!Object.hasOwn(fields, part.name)) {
        if (!complete) continue;
        count.n += 1;
        emit({ code: "LS-REQ-BODY-FIELD-DROPPED", kind: "body-field-dropped", at: { in: "body", name: part.name, pointer }, ...pair(`part ${part.name}`, `no part ${part.name}`), wireEqualsInput: false });
        continue;
      }
      const sent = fields[part.name];
      const text = typeof sent === "string" ? sent : sent instanceof Uint8Array ? Buffer.from(sent).toString("latin1") : JSON.stringify(sent);
      if (part.text !== undefined && text !== part.text && !sameValue(sent, part.text)) {
        count.n += 1;
        emit({ code: "LS-REQ-BODY-FIELD-CHANGED", kind: "body-field-changed", at: { in: "body", name: part.name, pointer }, ...pair(short(part.text), short(text)), wireEqualsInput: false });
      } else if (part.sha256 !== undefined && typeof text === "string") {
        const digest = createHash("sha256").update(Buffer.from(text, "latin1")).digest("hex");
        if (digest !== part.sha256) {
          count.n += 1;
          emit({ code: "LS-REQ-BODY-FIELD-CHANGED", kind: "body-field-changed", at: { in: "body", name: part.name, pointer }, ...pair(`part ${part.name} with sha256 ${part.sha256.slice(0, 12)}`, `sha256 ${digest.slice(0, 12)}`), wireEqualsInput: false });
        }
      }
    }
    return;
  }
  if (expected.sha256 !== undefined) {
    const digest = createHash("sha256").update(Buffer.from(request.bodyBase64, "base64")).digest("hex");
    if (digest !== expected.sha256) {
      emit({ code: "LS-REQ-BODY-FIELD-CHANGED", kind: "body-field-changed", at: { in: "body", pointer: "/body" }, ...pair(`body bytes with sha256 ${expected.sha256.slice(0, 12)}`, `sha256 ${digest.slice(0, 12)}`), wireEqualsInput: false });
    }
  }
}
