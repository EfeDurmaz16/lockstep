/**
 * A response script for the recording server. Plain JSON on purpose: it lives in
 * bench data and fixtures, so it holds no RegExp objects and no functions. Patterns
 * are RegExp source strings, compiled by the server when the script is loaded.
 */

export interface StepMatch {
  /** Upper case; absent matches any. */
  method?: string;
  /** Exact path, without query. */
  path?: string;
  /** RegExp source, tested against the path without query. */
  pathPattern?: string;
  /** Key to RegExp source; every listed key must be present and match. */
  query?: Record<string, string>;
  /** Lower-case name to RegExp source. */
  header?: Record<string, string>;
  /** Substring of the UTF-8 body. */
  bodyContains?: string;
}

export type BodySpec =
  | { json: unknown }
  | { text: string }
  | { base64: string }
  | { sse: Array<{ event?: string; data: string; id?: string; delayMs?: number }> }
  | { empty: true };

export interface Respond {
  status: number;
  headers?: Record<string, string | string[]>;
  /** Absent means empty. */
  body?: BodySpec;
  /** Before the first byte of this response. */
  delayMs?: number;
}

export type Fault =
  /** Destroy the socket before any response byte. */
  | { kind: "reset" }
  /** Hold the request this long, then destroy the socket. */
  | { kind: "hang"; ms: number }
  /** Send headers and this many body bytes, then destroy. */
  | { kind: "truncate"; afterBytes: number }
  | { kind: "slow-body"; chunkBytes: number; intervalMs: number };

export interface Step {
  id?: string;
  match: StepMatch;
  /** The n-th request that matches this step gets respond[min(n, respond.length - 1)]. */
  respond: Respond[];
  /** Added to every response of this step. */
  delayMs?: number;
  /** Applied instead of respond[n] to the attempts listed in faultOn (default: attempt 0 only). */
  fault?: Fault;
  faultOn?: number[];
  /** Stop matching after this many requests; later requests fall through to the next step. */
  times?: number;
}

export interface Script {
  name?: string;
  /** First matching step with capacity left wins. */
  steps: Step[];
  /** Used when no step matches. Default: 501 with header x-wirekit-unmatched: 1 and an empty body. */
  fallback?: Respond;
}

type Errors = string[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegative(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function checkPattern(source: unknown, where: string, errors: Errors): void {
  if (typeof source !== "string") {
    errors.push(`${where}: must be a RegExp source string`);
    return;
  }
  try {
    new RegExp(source);
  } catch (error) {
    errors.push(`${where}: invalid RegExp ${JSON.stringify(source)}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function checkPatternMap(value: unknown, where: string, errors: Errors): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object of name to RegExp source`);
    return;
  }
  for (const [name, source] of Object.entries(value)) checkPattern(source, `${where}.${name}`, errors);
}

function checkMatch(value: unknown, where: string, errors: Errors): void {
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return;
  }
  const known = new Set(["method", "path", "pathPattern", "query", "header", "bodyContains"]);
  for (const key of Object.keys(value)) if (!known.has(key)) errors.push(`${where}: unknown key ${key}`);
  if (value.method !== undefined && (typeof value.method !== "string" || value.method !== value.method.toUpperCase() || !value.method)) {
    errors.push(`${where}.method: must be a non-empty upper-case string`);
  }
  if (value.path !== undefined && (typeof value.path !== "string" || value.path.includes("?"))) {
    errors.push(`${where}.path: must be a string without a query`);
  }
  if (value.pathPattern !== undefined) checkPattern(value.pathPattern, `${where}.pathPattern`, errors);
  checkPatternMap(value.query, `${where}.query`, errors);
  checkPatternMap(value.header, `${where}.header`, errors);
  if (isRecord(value.header)) {
    for (const name of Object.keys(value.header)) {
      if (name !== name.toLowerCase()) errors.push(`${where}.header.${name}: header names must be lower case`);
    }
  }
  if (value.bodyContains !== undefined && typeof value.bodyContains !== "string") errors.push(`${where}.bodyContains: must be a string`);
}

function checkBody(value: unknown, where: string, errors: Errors): void {
  if (!isRecord(value)) {
    errors.push(`${where}: must be one of {json}, {text}, {base64}, {sse}, {empty: true}`);
    return;
  }
  const keys = Object.keys(value);
  if (keys.length !== 1) {
    errors.push(`${where}: must have exactly one of json, text, base64, sse, empty`);
    return;
  }
  const [kind] = keys;
  if (kind === "json") return;
  if (kind === "text") {
    if (typeof value.text !== "string") errors.push(`${where}.text: must be a string`);
    return;
  }
  if (kind === "base64") {
    if (typeof value.base64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.base64)) errors.push(`${where}.base64: must be base64 text`);
    return;
  }
  if (kind === "empty") {
    if (value.empty !== true) errors.push(`${where}.empty: must be true`);
    return;
  }
  if (kind === "sse") {
    if (!Array.isArray(value.sse)) {
      errors.push(`${where}.sse: must be an array of events`);
      return;
    }
    value.sse.forEach((event, index) => {
      const at = `${where}.sse[${index}]`;
      if (!isRecord(event)) {
        errors.push(`${at}: must be an object`);
        return;
      }
      if (typeof event.data !== "string") errors.push(`${at}.data: must be a string`);
      if (event.event !== undefined && (typeof event.event !== "string" || /[\r\n]/.test(event.event))) errors.push(`${at}.event: must be a one-line string`);
      if (event.id !== undefined && (typeof event.id !== "string" || /[\r\n]/.test(event.id))) errors.push(`${at}.id: must be a one-line string`);
      if (event.delayMs !== undefined && !nonNegative(event.delayMs)) errors.push(`${at}.delayMs: must be a non-negative number`);
    });
    return;
  }
  errors.push(`${where}: unknown body kind ${kind}`);
}

function checkRespond(value: unknown, where: string, errors: Errors): void {
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return;
  }
  if (typeof value.status !== "number" || !Number.isInteger(value.status) || value.status < 100 || value.status > 599) {
    errors.push(`${where}.status: must be an integer from 100 to 599`);
  }
  if (value.headers !== undefined) {
    if (!isRecord(value.headers)) errors.push(`${where}.headers: must be an object`);
    else {
      for (const [name, header] of Object.entries(value.headers)) {
        const ok = typeof header === "string" || (Array.isArray(header) && header.every((item) => typeof item === "string"));
        if (!ok) errors.push(`${where}.headers.${name}: must be a string or an array of strings`);
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) errors.push(`${where}.headers.${name}: not a valid header name`);
      }
    }
  }
  if (value.body !== undefined) checkBody(value.body, `${where}.body`, errors);
  if (value.delayMs !== undefined && !nonNegative(value.delayMs)) errors.push(`${where}.delayMs: must be a non-negative number`);
}

function checkFault(value: unknown, where: string, errors: Errors): void {
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return;
  }
  switch (value.kind) {
    case "reset":
      return;
    case "hang":
      if (!nonNegative(value.ms)) errors.push(`${where}.ms: must be a non-negative number`);
      return;
    case "truncate":
      if (!nonNegative(value.afterBytes) || !Number.isInteger(value.afterBytes)) errors.push(`${where}.afterBytes: must be a non-negative integer`);
      return;
    case "slow-body":
      if (typeof value.chunkBytes !== "number" || !Number.isInteger(value.chunkBytes) || value.chunkBytes < 1) errors.push(`${where}.chunkBytes: must be a positive integer`);
      if (!nonNegative(value.intervalMs)) errors.push(`${where}.intervalMs: must be a non-negative number`);
      return;
    default:
      errors.push(`${where}.kind: must be reset, hang, truncate or slow-body`);
  }
}

function checkStep(value: unknown, where: string, errors: Errors): void {
  if (!isRecord(value)) {
    errors.push(`${where}: must be an object`);
    return;
  }
  if (value.id !== undefined && typeof value.id !== "string") errors.push(`${where}.id: must be a string`);
  checkMatch(value.match, `${where}.match`, errors);
  if (!Array.isArray(value.respond) || value.respond.length === 0) errors.push(`${where}.respond: must be a non-empty array`);
  else value.respond.forEach((respond, index) => checkRespond(respond, `${where}.respond[${index}]`, errors));
  if (value.delayMs !== undefined && !nonNegative(value.delayMs)) errors.push(`${where}.delayMs: must be a non-negative number`);
  if (value.fault !== undefined) checkFault(value.fault, `${where}.fault`, errors);
  if (value.faultOn !== undefined) {
    if (!Array.isArray(value.faultOn) || !value.faultOn.every((item) => Number.isInteger(item) && (item as number) >= 0)) {
      errors.push(`${where}.faultOn: must be an array of non-negative integers`);
    }
    if (value.fault === undefined) errors.push(`${where}.faultOn: given without a fault`);
  }
  if (value.times !== undefined && (typeof value.times !== "number" || !Number.isInteger(value.times) || value.times < 1)) {
    errors.push(`${where}.times: must be a positive integer`);
  }
}

/** Checks the shape and compiles every pattern once. The server refuses a script this rejects. */
export function validateScript(value: unknown): { ok: true; script: Script } | { ok: false; errors: string[] } {
  const errors: Errors = [];
  if (!isRecord(value)) return { ok: false, errors: ["script: must be an object"] };
  if (value.name !== undefined && typeof value.name !== "string") errors.push("script.name: must be a string");
  if (!Array.isArray(value.steps)) errors.push("script.steps: must be an array");
  else value.steps.forEach((step, index) => checkStep(step, `script.steps[${index}]`, errors));
  if (value.fallback !== undefined) checkRespond(value.fallback, "script.fallback", errors);
  return errors.length ? { ok: false, errors } : { ok: true, script: value as unknown as Script };
}
