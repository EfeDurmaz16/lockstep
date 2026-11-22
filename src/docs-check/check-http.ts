import type { Operation, Schema } from "../ir.js";
import { resolveSchema } from "../schema.js";
import type { HttpCall, Quote, Span } from "./shell.js";
import {
  acceptedKinds,
  allFieldNames,
  enumValues,
  hostIsApi,
  isValuePlaceholder,
  jsonKind,
  routeDocPath,
  swallowedMessage,
  swallowedSegment,
  nearestName,
  objectView,
  opLabel,
  paramExample,
  suggestValue,
  type SpecIndex,
} from "./spec.js";
import type { FindingKind, Severity, TextEdit } from "./types.js";

/** One problem in one example, before it is pinned to a docs file and line. */
export interface CallIssue {
  kind: FindingKind;
  severity: Severity;
  message: string;
  /** Offset inside the block's code, used to compute the docs line. */
  offset?: number;
  /** 0-based line inside the block when no offset is known. */
  line: number;
  found?: string;
  expected?: string;
  edits?: TextEdit[];
  operation?: string;
}

export interface HttpCheckResult {
  op?: Operation;
  /** The request path in spec terms (server base path removed). */
  matchedPath?: string;
  skipped?: string;
  /** Set when the route was checked but the body could not be read (`-d @file`, a heredoc), with why. */
  partial?: string;
  issues: CallIssue[];
}

function quoteJson(text: string, quote: Quote | undefined): string {
  return quote === "double" ? text.replace(/(["\\$`])/g, "\\$1") : text;
}

/** First `"key"` followed by `:` inside a span, honoring shell double-quote escaping. */
function findKey(code: string, span: Span | undefined, key: string): { start: number; end: number } | undefined {
  if (!span) return undefined;
  const slice = code.slice(span.start, span.end);
  for (const needle of [`"${key}"`, `\\"${key}\\"`, `'${key}'`]) {
    const re = new RegExp(`${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`);
    const match = re.exec(slice);
    if (match) return { start: span.start + match.index, end: span.start + match.index + needle.length };
  }
  return undefined;
}

function findValue(code: string, span: Span | undefined, value: string): { start: number; end: number } | undefined {
  if (!span) return undefined;
  const slice = code.slice(span.start, span.end);
  for (const needle of [`"${value}"`, `\\"${value}\\"`]) {
    const at = slice.indexOf(needle);
    if (at !== -1) return { start: span.start + at, end: span.start + at + needle.length };
  }
  return undefined;
}

function keyEdit(code: string, span: Span | undefined, oldKey: string, newKey: string): TextEdit[] | undefined {
  const at = findKey(code, span, oldKey);
  if (!at) return undefined;
  const raw = code.slice(at.start, at.end);
  return [{ start: at.start, end: at.end, text: raw.replace(oldKey, newKey) }];
}

function insertFieldEdit(code: string, span: Span | undefined, key: string, value: unknown, objectStart?: number): TextEdit[] | undefined {
  if (!span) return undefined;
  const brace = objectStart ?? code.indexOf("{", span.start);
  if (brace === -1 || brace >= span.end) return undefined;
  const next = code[brace + 1];
  const pair = quoteJson(`"${key}": ${JSON.stringify(value)}`, span.quote);
  const multiline = next === "\n";
  if (multiline) {
    const lineEnd = code.indexOf("\n", brace + 2);
    const following = code.slice(brace + 2, lineEnd === -1 ? undefined : lineEnd);
    const indent = /^\s*/.exec(following)?.[0] ?? "  ";
    return [{ start: brace + 1, end: brace + 1, text: `\n${indent}${pair},` }];
  }
  const empty = /^\s*\}/.test(code.slice(brace + 1));
  return [{ start: brace + 1, end: brace + 1, text: empty ? pair : `${pair}, ` }];
}

function lineOfOffset(code: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < code.length; i += 1) if (code.charCodeAt(i) === 10) line += 1;
  return line;
}

/** Walk a JSON body against a request schema. Unknown keys, missing required keys, enum and type mismatches. */
export function checkBodyValue(
  value: unknown,
  schema: Schema | undefined,
  schemas: Record<string, Schema>,
  report: (issue: { kind: FindingKind; path: string[]; name: string; found?: string; expected?: string; suggestion?: string; fieldSchema?: Schema; objectValue?: unknown }) => void,
  path: string[] = [],
  depth = 0,
): void {
  if (!schema || depth > 8 || isValuePlaceholder(value)) return;
  const kinds = acceptedKinds(schema, schemas);
  const actual = jsonKind(value);
  if (kinds && !kinds.has(actual) && !(actual === "integer" && kinds.has("number"))) {
    report({ kind: "invalid-type", path, name: path.at(-1) ?? "body", found: actual, expected: [...kinds].join(" | ") });
    return;
  }
  if (typeof value === "string") {
    const allowed = enumValues(schema, schemas);
    if (allowed && !allowed.includes(value)) {
      report({ kind: "invalid-enum", path, name: path.at(-1) ?? "body", found: value, expected: allowed.join(", "), suggestion: nearestName(value, allowed) ?? allowed[0] });
    }
    return;
  }
  if (Array.isArray(value)) {
    const resolvedItems = itemsOf(schema, schemas);
    value.forEach((item, i) => checkBodyValue(item, resolvedItems, schemas, report, [...path, String(i)], depth + 1));
    return;
  }
  if (value && typeof value === "object") {
    const view = objectView(schema, schemas, value);
    if (!view) return;
    const record = value as Record<string, unknown>;
    if (view.closed) {
      for (const key of Object.keys(record)) {
        if (key in view.properties) continue;
        report({ kind: "unknown-field", path: [...path, key], name: key, suggestion: nearestName(key, Object.keys(view.properties).filter((name) => !(name in record))), objectValue: record });
      }
    }
    for (const name of view.required) {
      if (name in record) continue;
      const renamedFrom = Object.keys(record).find((key) => !(key in view.properties) && nearestName(key, [name]) === name);
      if (renamedFrom) continue;
      report({ kind: "missing-required", path: [...path, name], name, fieldSchema: view.properties[name], objectValue: record });
    }
    for (const [key, child] of Object.entries(record)) {
      const fieldSchema = view.properties[key];
      if (fieldSchema) checkBodyValue(child, fieldSchema, schemas, report, [...path, key], depth + 1);
    }
  }
}

function itemsOf(schema: Schema, schemas: Record<string, Schema>): Schema | undefined {
  const resolved = schema.kind === "ref" ? schemas[schema.name] : schema;
  if (!resolved) return undefined;
  if (resolved.kind === "array") return resolved.items;
  if (resolved.kind === "union") {
    const array = resolved.variants.find((variant) => (variant.kind === "ref" ? schemas[variant.name]?.kind : variant.kind) === "array");
    return array ? itemsOf(array, schemas) : undefined;
  }
  return undefined;
}

/** Position of the object literal that holds a JSON path, found by walking keys in source order. */
function objectStartFor(code: string, span: Span | undefined, path: string[]): number | undefined {
  if (!span) return undefined;
  let cursor = code.indexOf("{", span.start);
  if (cursor === -1 || cursor >= span.end) return undefined;
  for (const key of path) {
    if (/^\d+$/.test(key)) {
      const next = code.indexOf("{", cursor + 1);
      if (next === -1 || next >= span.end) return undefined;
      cursor = next;
      continue;
    }
    const at = findKey(code, { start: cursor, end: span.end, quote: span.quote }, key);
    if (!at) return undefined;
    const next = code.indexOf("{", at.end);
    if (next === -1 || next >= span.end) return undefined;
    cursor = next;
  }
  return cursor;
}

function authQueryNames(index: SpecIndex): Set<string> {
  const out = new Set<string>();
  const schemes = [index.ir.authScheme, ...Object.values(index.ir.authSchemes ?? {})];
  for (const scheme of schemes) if (scheme?.kind === "apiKey" && scheme.in === "query" && scheme.name) out.add(scheme.name);
  return out;
}

/** The primitive a query value fails to be (`limit=abc` for an integer), or undefined when it fits or is a placeholder. */
function queryTypeMismatch(schema: Schema, schemas: Record<string, Schema>, value: string): "integer" | "number" | "boolean" | undefined {
  if (isValuePlaceholder(value) || /^[{:<$[%]/.test(value) || /^[A-Z][A-Z0-9_]{2,}$/.test(value)) return undefined;
  const resolved = resolveSchema(schema, schemas);
  const parts = value.split(",");
  if (resolved.kind === "integer") return parts.every((part) => /^-?\d+$/.test(part)) ? undefined : "integer";
  if (resolved.kind === "number") return parts.every((part) => part.trim() !== "" && Number.isFinite(Number(part))) ? undefined : "number";
  if (resolved.kind === "boolean") return /^(true|false|1|0)$/i.test(value) ? undefined : "boolean";
  return undefined;
}

/** Check one HTTP request from an example against the spec. */
export function checkHttpCall(index: SpecIndex, call: HttpCall, code: string): HttpCheckResult {
  if (call.hostKind === "absolute" && !hostIsApi(index, call.host)) {
    return { skipped: `calls ${call.host}, not the spec server`, issues: [] };
  }
  const issues: CallIssue[] = [];
  const route = routeDocPath(index, call.method, call.path);
  const urlSpan = call.spans.url;
  if (route.kind === "none") {
    const edits: TextEdit[] = [];
    if (route.nearest && urlSpan) {
      const raw = code.slice(urlSpan.start, urlSpan.end);
      const at = raw.indexOf(call.path);
      const fixedPath = rebuildPath(call.path, route.nearest.path);
      if (at !== -1) edits.push({ start: urlSpan.start + at, end: urlSpan.start + at + call.path.length, text: fixedPath });
    }
    issues.push({
      kind: "unknown-endpoint",
      severity: "error",
      message: `${call.method} ${call.path} is not in the spec${route.nearest ? `; closest is ${route.nearest.method} ${route.nearest.path}` : ""}`,
      found: `${call.method} ${call.path}`,
      expected: route.nearest ? `${route.nearest.method} ${route.nearest.path}` : undefined,
      offset: urlSpan?.start,
      line: call.line,
      edits: edits.length ? edits : undefined,
    });
    return { issues };
  }
  const swallowed = route.kind === "match" ? swallowedSegment(index, route.op.path, route.path) : swallowedSegment(index, route.template, route.path);
  if (swallowed) {
    issues.push({
      kind: "unknown-endpoint",
      severity: "warning",
      message: swallowedMessage(call.method, call.path, swallowed),
      found: `${call.method} ${call.path}`,
      offset: urlSpan?.start,
      line: call.line,
    });
    return { issues };
  }
  if (route.kind === "wrong-method") {
    const want = route.allowed[0]!;
    const edits: TextEdit[] = [];
    if (call.spans.method) edits.push({ start: call.spans.method.start, end: call.spans.method.end, text: call.spans.method.quote === "single" ? `'${want}'` : call.spans.method.quote === "double" ? `"${want}"` : want });
    else if (call.via === "curl" && call.spans.command) edits.push({ start: call.spans.command.end, end: call.spans.command.end, text: ` -X ${want}` });
    issues.push({
      kind: "wrong-method",
      severity: "error",
      message: `${route.template} does not accept ${call.method}; the spec declares ${route.allowed.join(", ")}`,
      found: call.method,
      expected: route.allowed.join(", "),
      offset: call.spans.method?.start ?? urlSpan?.start,
      line: call.line,
      edits: edits.length ? edits : undefined,
    });
    return { issues };
  }

  const op = route.op;
  // A word sitting where the spec has an id (`/segments/metrics` read as `/segments/{id}`) usually means the docs
  // name a route the spec lacks; say how the route was matched so the reader sees it.
  const wordValues = Object.entries(route.pathValues).filter(([, value]) => /^[a-z][a-z_-]{2,}$/.test(value));
  const label = wordValues.length ? `${opLabel(op)} (matched with ${wordValues.map(([name, value]) => `${name}=${value}`).join(", ")})` : opLabel(op);
  const schemas = index.ir.schemas;

  for (const param of op.pathParams) {
    const value = route.pathValues[param.name];
    if (value === undefined || isValuePlaceholder(value) || /^[{:<$[]/.test(value)) continue;
    const allowed = enumValues(param.schema, schemas);
    if (allowed && !allowed.includes(value)) {
      issues.push({ kind: "invalid-enum", severity: "error", message: `path parameter ${param.name} is "${value}"; the spec allows ${allowed.join(", ")}`, found: value, expected: allowed.join(", "), offset: urlSpan?.start, line: call.line, operation: opLabel(op) });
    }
  }

  const declared = new Map(op.queryParams.map((param) => [param.name, param]));
  const ignored = new Set([...authQueryNames(index), ...Object.keys(op.dispatch?.query ?? {})]);
  const sent = new Set<string>();
  for (const [rawKey, value] of call.query) {
    const key = rawKey.replace(/\[.*$/, "");
    sent.add(key);
    if (ignored.has(key)) continue;
    const param = declared.get(key) ?? declared.get(rawKey);
    if (!param) {
      const suggestion = nearestName(key, [...declared.keys()].filter((name) => !call.query.some(([sentKey]) => sentKey === name)));
      const edits = suggestion && urlSpan ? replaceInSpan(code, urlSpan, `${rawKey}=`, `${suggestion}=`) : undefined;
      issues.push({
        kind: "unknown-param",
        severity: "error",
        message: `query parameter ${key} is not declared for ${label}${suggestion ? `; did you mean ${suggestion}?` : ""}`,
        found: key,
        expected: suggestion,
        offset: urlSpan?.start,
        line: call.line,
        edits,
        operation: opLabel(op),
      });
      continue;
    }
    const wrongType = value ? queryTypeMismatch(param.schema, schemas, value) : undefined;
    if (wrongType) {
      issues.push({ kind: "invalid-type", severity: "error", message: `query parameter ${key}=${value} is not ${wrongType === "integer" ? "an integer" : `a ${wrongType}`}`, found: `${key}=${value}`, expected: wrongType, offset: urlSpan?.start, line: call.line, operation: opLabel(op) });
      continue;
    }
    const allowed = enumValues(param.schema, schemas);
    if (allowed && value && !isValuePlaceholder(value) && !value.split(",").every((part) => allowed.includes(part))) {
      const suggestion = nearestName(value, allowed) ?? allowed[0]!;
      issues.push({
        kind: "invalid-enum",
        severity: "error",
        message: `query parameter ${key}=${value} is not one of ${allowed.join(", ")}`,
        found: value,
        expected: allowed.join(", "),
        offset: urlSpan?.start,
        line: call.line,
        edits: urlSpan ? replaceInSpan(code, urlSpan, `${rawKey}=${value}`, `${rawKey}=${suggestion}`) : undefined,
        operation: opLabel(op),
      });
    }
  }
  for (const param of op.queryParams) {
    if (!param.required || sent.has(param.name)) continue;
    const renamed = call.query.some(([key]) => !declared.has(key) && nearestName(key, [param.name]) === param.name);
    if (renamed) continue;
    const example = paramExample(param, schemas);
    const edits = urlSpan ? appendQueryEdit(code, urlSpan, call, `${param.name}=${encodeURIComponent(example)}`) : undefined;
    issues.push({ kind: "missing-required", severity: "error", message: `required query parameter ${param.name} is missing`, expected: param.name, offset: urlSpan?.start, line: call.line, edits, operation: opLabel(op) });
  }

  // Only curl and raw HTTP carry every header literally; a script may build its headers at runtime.
  if (call.via === "curl" || call.via === "http") {
    const present = new Set(call.headers.map(([key]) => key.toLowerCase()));
    for (const param of op.headerParams) {
      const name = param.name.toLowerCase();
      if (!param.required || present.has(name) || ["content-type", "accept", "user-agent", "authorization"].includes(name)) continue;
      issues.push({ kind: "missing-required", severity: "warning", message: `required header ${param.name} is missing`, expected: param.name, offset: urlSpan?.start, line: call.line, operation: opLabel(op) });
    }
  }

  const body = call.body;
  const bodySpan = call.spans.body;
  if (!op.body && body && (body.kind === "json" || body.kind === "form") && ["GET", "DELETE", "HEAD"].includes(call.method) === false) {
    const keys = body.kind === "json" && body.value && typeof body.value === "object" ? Object.keys(body.value as object) : body.kind === "form" ? body.fields.map(([key]) => key) : [];
    if (keys.length) issues.push({ kind: "unknown-field", severity: "warning", message: `${label} takes no request body, but the example sends ${keys.join(", ")}`, found: keys.join(", "), offset: bodySpan?.start, line: call.line, operation: opLabel(op) });
  }
  if (op.body && op.bodyRequired && !body) {
    issues.push({ kind: "missing-required", severity: "error", message: `${label} requires a request body and the example sends none`, line: call.line, offset: urlSpan?.start, operation: opLabel(op) });
  }
  if (op.body && body?.kind === "json") {
    checkBodyValue(body.value, op.body, schemas, (issue) => {
      const where = issue.path.join(".");
      if (issue.kind === "unknown-field") {
        const at = findKey(code, bodySpan, issue.name);
        issues.push({
          kind: "unknown-field",
          severity: "error",
          message: `body field ${where} is not in the ${label} request schema${issue.suggestion ? `; did you mean ${[...issue.path.slice(0, -1), issue.suggestion].join(".")}?` : ""}`,
          found: where,
          expected: issue.suggestion,
          offset: at?.start ?? bodySpan?.start,
          line: call.line,
          edits: issue.suggestion ? keyEdit(code, bodySpan, issue.name, issue.suggestion) : undefined,
          operation: opLabel(op),
        });
      } else if (issue.kind === "missing-required") {
        const value = suggestValue(issue.fieldSchema, issue.name, schemas);
        issues.push({
          kind: "missing-required",
          severity: "error",
          message: `required body field ${where} is missing`,
          expected: where,
          offset: bodySpan?.start,
          line: call.line,
          edits: insertFieldEdit(code, bodySpan, issue.name, value, objectStartFor(code, bodySpan, issue.path.slice(0, -1))),
          operation: opLabel(op),
        });
      } else if (issue.kind === "invalid-enum") {
        const at = findValue(code, bodySpan, issue.found!);
        issues.push({
          kind: "invalid-enum",
          severity: "error",
          message: `body field ${where} is "${issue.found}"; the spec allows ${issue.expected}`,
          found: issue.found,
          expected: issue.expected,
          offset: at?.start ?? bodySpan?.start,
          line: call.line,
          edits: at && issue.suggestion ? [{ start: at.start, end: at.end, text: code.slice(at.start, at.end).replace(issue.found!, issue.suggestion) }] : undefined,
          operation: opLabel(op),
        });
      } else if (issue.kind === "invalid-type") {
        issues.push({ kind: "invalid-type", severity: "error", message: `body field ${where || "(root)"} is ${issue.found}; the spec wants ${issue.expected}`, found: issue.found, expected: issue.expected, offset: findKey(code, bodySpan, issue.name)?.start ?? bodySpan?.start, line: call.line, operation: opLabel(op) });
      }
    });
  }
  if (op.body && body?.kind === "form") {
    const view = objectView(op.body, schemas);
    if (view?.closed) {
      const sentFields = new Set(body.fields.map(([key]) => key.replace(/\[.*$/, "")));
      for (const key of sentFields) {
        if (key in view.properties) continue;
        const suggestion = nearestName(key, Object.keys(view.properties));
        issues.push({ kind: "unknown-field", severity: "error", message: `form field ${key} is not in the ${label} request schema${suggestion ? `; did you mean ${suggestion}?` : ""}`, found: key, expected: suggestion, offset: bodySpan?.start, line: call.line, operation: opLabel(op) });
      }
      for (const name of view.required) {
        if (sentFields.has(name)) continue;
        issues.push({ kind: "missing-required", severity: "error", message: `required form field ${name} is missing`, expected: name, offset: bodySpan?.start, line: call.line, operation: opLabel(op) });
      }
    }
  }

  for (const jq of call.responsePaths ?? []) {
    const missing = missingResponsePath(op.success, jq.path, schemas);
    if (missing) {
      issues.push({ kind: "unknown-response-field", severity: "error", message: `response field ${jq.path.join(".")} is not in the ${label} response schema${missing.suggestion ? `; did you mean ${missing.suggestion}?` : ""}`, found: jq.path.join("."), expected: missing.suggestion, offset: jq.start, line: lineOfOffset(code, jq.start), operation: opLabel(op) });
    }
  }
  const partial = op.body && body?.kind === "unparsed" ? `${body.reason}; only the route was checked` : undefined;
  return { op, matchedPath: route.path, issues, ...(partial ? { partial } : {}) };
}

/** The first segment of a dotted response path the schema does not declare. */
export function missingResponsePath(schema: Schema, path: string[], schemas: Record<string, Schema>): { at: string; suggestion?: string } | undefined {
  let current: Schema | undefined = schema;
  for (const segment of path) {
    if (!current) return undefined;
    while (current) {
      const items = itemsOf(current, schemas);
      if (!items) break;
      current = items;
    }
    const view = objectView(current, schemas);
    if (!view || !view.closed) return undefined;
    const next: Schema | undefined = view.properties[segment];
    if (!next) return { at: segment, suggestion: nearestName(segment, Object.keys(view.properties)) };
    current = next;
  }
  return undefined;
}

/** Response sample keys the response schema does not declare. Nested objects and arrays are walked. */
export function checkResponseValue(value: unknown, schema: Schema, schemas: Record<string, Schema>, path: string[] = [], depth = 0): { path: string[]; suggestion?: string }[] {
  if (depth > 8 || value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    const items = itemsOf(schema, schemas);
    return items ? value.slice(0, 3).flatMap((item, i) => checkResponseValue(item, items, schemas, [...path, String(i)], depth + 1)) : [];
  }
  const view = objectView(schema, schemas, value);
  if (!view || !view.closed) return [];
  const out: { path: string[]; suggestion?: string }[] = [];
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    const field = view.properties[key];
    if (!field) {
      out.push({ path: [...path, key], suggestion: nearestName(key, Object.keys(view.properties).filter((name) => !(name in record))) });
      continue;
    }
    out.push(...checkResponseValue(child, field, schemas, [...path, key], depth + 1));
  }
  return out;
}

export function fieldKnownAnywhere(op: Operation, name: string, schemas: Record<string, Schema>, where: "body" | "response"): boolean {
  const names = allFieldNames(where === "body" ? op.body : op.success, schemas);
  return names.has(name);
}

function replaceInSpan(code: string, span: Span, from: string, to: string): TextEdit[] | undefined {
  const at = code.slice(span.start, span.end).indexOf(from);
  return at === -1 ? undefined : [{ start: span.start + at, end: span.start + at + from.length, text: to }];
}

function appendQueryEdit(code: string, span: Span, call: HttpCall, pair: string): TextEdit[] | undefined {
  const raw = code.slice(span.start, span.end);
  const quoted = /^['"]/.test(raw) || raw.startsWith("$'");
  const end = quoted ? span.end - 1 : span.end;
  return [{ start: end, end, text: `${call.query.length || raw.includes("?") ? "&" : "?"}${pair}` }];
}

/** Keep the docs' concrete values where the suggested template has a parameter. */
function rebuildPath(docPath: string, template: string): string {
  const doc = docPath.split("/");
  const spec = template.split("/");
  // The docs may carry the server base path (`/v2`) that spec paths leave out: keep it.
  const prefix = doc.length > spec.length ? doc.slice(0, doc.length - spec.length + 1) : [""];
  const rest = doc.length > spec.length ? ["", ...doc.slice(doc.length - spec.length + 1)] : doc;
  if (rest.length !== spec.length) return template;
  const rebuilt = spec.map((segment, i) => (segment.startsWith("{") ? rest[i]! : segment)).slice(1).join("/");
  return `${prefix.join("/")}/${rebuilt}`;
}
