/**
 * One answer of the stand-in. Per request: route, read the credential, decode parameters and body
 * with the contract's own decoders, answer a declared 4xx when the request breaks the contract,
 * else act on the store by the role the flow graph gives the operation and shape the answer from
 * the response schema, then run the answer through the response validator.
 *
 * The answer is always built on `exampleResponse` (the declared example or a generated value that
 * passes the schema) and the stored record is laid over it only as far as the schema still holds.
 * An answer that fails its own schema is sent all the same, counted, and marked with the header
 * STANDIN_INVALID_HEADER so the response judge blames the stand-in and never the API or a subject.
 */
import { exampleResponse, rowIdPath } from "../../cases/serialize.js";
import type { CaseInput } from "../../cases/types.js";
import { buildUnchecked, flatNode, generateValue } from "../../cases/values.js";
import { STANDIN_INVALID_HEADER } from "../../contract/marks.js";
import { decodeBody, decodeParam, queryPairs } from "../../contract/params.js";
import { pickResponse } from "../../contract/responses.js";
import { readSecurity } from "../../contract/security.js";
import type { Contract, ContractOperation, SchemaHandle, SchemaIssue } from "../../contract/types.js";
import type { PaginationFact, ParamSlot, ValuePath } from "../../graph/types.js";
import { isRecord, type JsonValue } from "../../source/json.js";
import { header, type WireRequest } from "../../wirekit/exchange.js";
import type { Respond } from "../../wirekit/script.js";
import type { StandInFailure, StandInStats } from "../types.js";
import { clone, entityPrefix, jsonMediaOf, jsonOf, nodeAtPath, readPath, rowsPath, writePath, type ResourceStore, type StandInState, type StoredRecord } from "./state.js";

export { STANDIN_INVALID_HEADER };
export const DEFAULT_PAGE_SIZE = 20;
/** The query key a Link header or next URL of the stand-in carries the page in. */
export const PAGE_KEY = "lockstep_page";
/** A record with more top-level fields than this is not fitted field by field. */
const MAX_FITTED_FIELDS = 60;

export interface StandInResponder {
  respond(request: WireRequest): Respond;
  stats(): StandInStats;
  failures(): StandInFailure[];
}

type Row = Record<string, JsonValue>;

function holesOf(template: string): string[] {
  return [...template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
}

function describe(issue: SchemaIssue): string {
  return `${issue.keyword} at ${issue.instancePath === "" ? "the root" : issue.instancePath}: ${issue.message}`;
}

/** Objects merge key by key, anything else is replaced (what a PATCH means to most APIs). */
function deepMerge(base: JsonValue, patch: JsonValue): JsonValue {
  if (!isRecord(base) || !isRecord(patch)) return clone(patch);
  const out: Row = clone(base) as Row;
  for (const [key, value] of Object.entries(patch)) out[key] = key in out ? deepMerge(out[key]!, value as JsonValue) : clone(value as JsonValue);
  return out;
}

/** 400, then 422, then the first declared 4xx that is not about credentials or a missing resource, then any declared 4xx, then 400. */
export function violationStatus(operation: ContractOperation): number {
  const declared = operation.responses.map((response) => response.status).filter((status): status is number => typeof status === "number" && status >= 400 && status <= 499);
  if (declared.includes(400)) return 400;
  if (declared.includes(422)) return 422;
  return declared.find((status) => status !== 401 && status !== 403 && status !== 404) ?? declared[0] ?? 400;
}

export function createResponder(contract: Contract, state: StandInState, options: { pageSize?: number } = {}): StandInResponder {
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const stats: StandInStats = { answers: 0, invalid: 0, undeclaredStatus: 0, partial: 0, unrouted: 0, rejected: 0 };
  const failures: StandInFailure[] = [];

  /* ------------------------------------------------------------- finishing */

  const finish = (operation: ContractOperation, respond: Respond): Respond => {
    const picked = pickResponse(operation, respond.status);
    if (picked.via === "none") stats.undeclaredStatus += 1;
    const body = jsonOf(respond);
    const schema = body === undefined ? undefined : picked.response?.media.find((media) => media.kind === "json")?.schema;
    const issues = schema ? schema.validate(body, "response") : [];
    if (issues.length === 0) return respond;
    return marked(operation, respond, issues.map((issue) => ({ keyword: issue.keyword, schemaPointer: issue.schemaPointer, instancePath: issue.instancePath, message: issue.message })));
  };

  const marked = (operation: ContractOperation, respond: Respond, issues: Array<Omit<StandInFailure, "operationKey" | "status">>): Respond => {
    stats.invalid += 1;
    failures.push({ operationKey: operation.key, status: respond.status, ...issues[0]! });
    return { ...respond, headers: { ...(respond.headers ?? {}), [STANDIN_INVALID_HEADER]: String(issues.length) } };
  };

  const plain = (status: number, code: string, message: string, headers?: Record<string, string>): Respond => ({ status, ...(headers ? { headers } : {}), body: { json: { error: code, message } } });

  /** An error answer in the shape the operation declares for the status; a bare JSON error when it declares none. */
  const errorAnswer = (operation: ContractOperation, status: number, code: string, detail: string): Respond => {
    const response = pickResponse(operation, status).response;
    if (!response) return finish(operation, plain(status, code, detail));
    const headers: Record<string, string> = {};
    for (const entry of response.headers) {
      if (!entry.required) continue;
      const made = entry.schema ? generateValue(entry.schema, "required", state.seed, "response", { name: entry.wire }) : undefined;
      headers[entry.wire.toLowerCase()] = made?.ok ? (typeof made.value === "string" ? made.value : JSON.stringify(made.value)) : "lockstep";
    }
    const out: Respond = { status };
    const media = response.media.find((entry) => entry.kind === "json");
    if (media) {
      let body: JsonValue | undefined = media.examples.length > 0 ? clone(media.examples[0]!) : undefined;
      if (body === undefined && media.schema) {
        let made = generateValue(media.schema, "required", state.seed, "response", { name: "error" });
        if (!made.ok) made = generateValue(media.schema, "full", state.seed, "response", { name: "error" });
        if (made.ok) body = made.value;
      }
      if (body === undefined) body = { error: code, message: detail };
      // The reason goes into the body where the shape has a place for free text and still holds.
      if (isRecord(body) && media.schema) {
        for (const field of ["message", "detail", "error_description", "description"]) {
          if (typeof body[field] !== "string") continue;
          const next = { ...body, [field]: detail };
          if (media.schema.validate(next, "response").length === 0) body = next;
          break;
        }
      }
      out.body = { json: body };
      if (media.mediaType.toLowerCase() !== "application/json") headers["content-type"] = media.mediaType;
    }
    if (Object.keys(headers).length > 0) out.headers = headers;
    return finish(operation, out);
  };

  /* --------------------------------------------------------------- shaping */

  /**
   * Lays `record` over the entity of a valid body, as far as the schema still holds: the record
   * as it is, then the record over the generated entity, then field by field. `whole` builds the
   * full body from one entity. Returns the entity to send and whether every field made it.
   */
  const fit = (record: Row, template: unknown, valid: (entity: Row) => boolean): { entity: Row; complete: boolean } => {
    if (valid(record)) return { entity: clone(record), complete: true };
    const base: Row = isRecord(template) ? (clone(template) as Row) : {};
    const merged = { ...base, ...clone(record) };
    if (valid(merged)) return { entity: merged, complete: true };
    let entity = base;
    let complete = true;
    const fields = Object.entries(record);
    if (fields.length > MAX_FITTED_FIELDS) return { entity: base, complete: false };
    for (const [key, value] of fields) {
      const next = { ...entity, [key]: clone(value) };
      if (valid(next)) entity = next;
      else complete = false;
    }
    return { entity, complete };
  };

  /**
   * The operation's success answer with the stored record in it. A body that is not an object
   * where the resource would sit (a bare `true`, a text) is not the resource and is sent as it is.
   * `echoOnly` (a delete) shows only the fields the answer already has, with the record's values:
   * a deletion receipt names the record, it is not the record.
   */
  const withRecord = (operation: ContractOperation, base: Respond, store: ResourceStore, record: StoredRecord, echoOnly = false): Respond => {
    const body = jsonOf(base);
    if (body === undefined) return base;
    const schema = jsonMediaOf(operation, base.status)?.schema;
    const prefix = entityPrefix(body, store.def.idField);
    const template = readPath(body, prefix);
    if (!isRecord(template)) return base;
    const shown: Row = echoOnly ? Object.fromEntries(Object.entries(record.value).filter(([key]) => key in template)) : record.value;
    const whole = (entity: Row): JsonValue => writePath(body, prefix, entity);
    const fitted = fit(echoOnly ? { ...(clone(template) as Row), ...shown } : shown, template, (entity) => !schema || schema.validate(whole(entity), "response").length === 0);
    if (!fitted.complete) stats.partial += 1;
    return { ...base, body: { json: whole(fitted.entity) } };
  };

  /* ------------------------------------------------------------ pagination */

  const slotValue = (slot: ParamSlot | undefined, request: WireRequest, input: CaseInput): unknown => {
    if (!slot) return undefined;
    if (slot.in === "query") return input.query[slot.name] ?? queryPairs(request.query).find(([name]) => name === slot.name)?.[1];
    if (slot.in === "header") return header(request, slot.name);
    return isRecord(input.body) ? input.body[slot.name] : undefined;
  };

  interface Edit { path: ValuePath; candidates: Array<JsonValue | undefined> }
  interface Paged { rows: StoredRecord[]; edits: Edit[]; headers: Record<string, string> }

  const pageOf = (operation: ContractOperation, fact: PaginationFact | undefined, request: WireRequest, input: CaseInput, rows: StoredRecord[], schema: SchemaHandle | undefined): Paged => {
    if (!fact) return { rows, edits: [], headers: {} };
    const asked = Number(slotValue(fact.limit, request, input));
    const limit = Number.isInteger(asked) && asked > 0 ? asked : pageSize;
    const total = rows.length;
    const scheme = fact.scheme;
    const slice = (offset: number): { rows: StoredRecord[]; last: boolean; next: number } => {
      const from = Number.isInteger(offset) && offset > 0 ? offset : 0;
      return { rows: rows.slice(from, from + limit), last: from + limit >= total, next: from + limit };
    };
    const origin = `http://${header(request, "host") ?? "127.0.0.1"}`;
    const nextLink = (page: number): string => {
      const kept = queryPairs(request.query).filter(([name]) => name !== PAGE_KEY);
      const query = [...kept, [PAGE_KEY, String(page)] as [string, string]].map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join("&");
      return `${request.path}?${query}`;
    };
    const pageIndex = (): number => {
      const raw = Number(queryPairs(request.query).find(([name]) => name === PAGE_KEY)?.[1]);
      return Number.isInteger(raw) && raw > 0 ? raw : 0;
    };
    if (scheme.kind === "cursor") {
      // `nextPath: []`: the response names no cursor field, so there is nothing to hand the next page out with. Everything is one page.
      if (scheme.nextPath.length === 0) return { rows, edits: [], headers: {} };
      const token = slotValue(scheme.in, request, input);
      const page = slice(token === undefined || token === null ? 0 : state.cursors.get(`${operation.key} ${String(token)}`) ?? 0);
      const edits: Edit[] = [];
      if (page.last) edits.push({ path: scheme.nextPath, candidates: [undefined, null, ""] });
      else {
        const node = schema ? nodeAtPath(schema, scheme.nextPath) : undefined;
        const made = schema && node ? buildUnchecked(schema, { ...node, example: undefined, examples: undefined, default: undefined }, "response", state.seed * 1000 + page.next, "cursor") : undefined;
        const candidates: JsonValue[] = [`lockstep_cursor_${page.next}`, ...(made !== undefined && made !== null && typeof made !== "object" ? [made] : [])];
        for (const candidate of candidates) state.cursors.set(`${operation.key} ${String(candidate)}`, page.next);
        edits.push({ path: scheme.nextPath, candidates });
      }
      if (scheme.donePath) edits.push({ path: scheme.donePath, candidates: [!page.last] });
      return { rows: page.rows, edits, headers: {} };
    }
    if (scheme.kind === "afterId") {
      const token = slotValue(scheme.in, request, input);
      const at = token === undefined || token === null ? -1 : rows.findIndex((row) => String(readPath(row.value, rowIdPath(scheme.idPath, fact.itemsPath)) ?? row.key) === String(token));
      const page = slice(at + 1);
      return { rows: page.rows, edits: [{ path: scheme.hasMorePath, candidates: [!page.last] }], headers: {} };
    }
    if (scheme.kind === "page") {
      const sent = Number(slotValue(scheme.in, request, input));
      const number = Number.isInteger(sent) && sent >= scheme.start ? sent : scheme.start;
      const page = slice((number - scheme.start) * limit);
      const edits: Edit[] = [];
      if (scheme.terminal !== "emptyPage") {
        const count = Math.max(1, Math.ceil(total / limit));
        if ("currentPath" in scheme.terminal) edits.push({ path: scheme.terminal.currentPath, candidates: [number] });
        edits.push({ path: scheme.terminal.totalPagesPath, candidates: [count, String(count)] });
      }
      return { rows: page.rows, edits, headers: {} };
    }
    if (scheme.kind === "offset") {
      const page = slice(Number(slotValue(scheme.in, request, input)));
      return { rows: page.rows, edits: scheme.totalPath ? [{ path: scheme.totalPath, candidates: [total] }] : [], headers: {} };
    }
    const index = pageIndex();
    const page = slice(index * limit);
    if (scheme.kind === "linkHeader") return { rows: page.rows, edits: [], headers: page.last ? {} : { link: `<${origin}${nextLink(index + 1)}>; rel="next"` } };
    return { rows: page.rows, edits: [{ path: scheme.nextPath, candidates: page.last ? [undefined, null, ""] : [`${origin}${nextLink(index + 1)}`, nextLink(index + 1)] }], headers: {} };
  };

  /** A list answer: the page of stored rows at the path the fact names, then the paging fields. */
  const listAnswer = (operation: ContractOperation, base: Respond, store: ResourceStore, request: WireRequest, input: CaseInput, scope: readonly string[]): Respond => {
    const body = jsonOf(base);
    if (body === undefined) return base;
    const fact = operation.node.pagination?.value;
    // A fact that says the body is the array, on a body that is an object, is the graph not having found the rows: look for them.
    const itemsPath = fact && (fact.itemsPath.length > 0 || Array.isArray(body)) ? fact.itemsPath : rowsPath(body);
    if (!itemsPath) return base;
    const schema = jsonMediaOf(operation, base.status)?.schema;
    const valid = (candidate: JsonValue): boolean => !schema || schema.validate(candidate, "response").length === 0;

    let rows = store.records.filter((record) => !record.scope || record.scope.every((value, index) => scope[index] === undefined || scope[index] === value));
    // A declared scalar query parameter that names a field of the rows filters by equality; paging inputs do not.
    const paging = new Set([fact?.limit, fact && "in" in fact.scheme ? fact.scheme.in : undefined].flatMap((slot) => (slot && slot.in === "query" ? [slot.name] : [])));
    for (const [name, value] of Object.entries(input.query)) {
      if (paging.has(name) || value === null || typeof value === "object" || !rows.some((record) => name in record.value)) continue;
      rows = rows.filter((record) => String(record.value[name]) === String(value));
    }
    const page = pageOf(operation, fact, request, input, rows, schema);

    const template = readPath(body, [...itemsPath, 0]);
    const asStored = page.rows.map((record) => clone(record.value));
    let items: JsonValue[] = asStored;
    if (!valid(writePath(body, itemsPath, items))) {
      let complete = true;
      items = page.rows.map((record) => {
        const fitted = fit(record.value, template, (entity) => valid(writePath(body, itemsPath, [entity])));
        complete &&= fitted.complete;
        return fitted.entity;
      });
      if (!complete) stats.partial += 1;
    }
    let out = writePath(body, itemsPath, items);
    for (const edit of page.edits) {
      const tried = edit.candidates.map((candidate) => writePath(out, edit.path, candidate));
      // No way of writing the field passes: the first is written anyway, so the walk still ends, and the answer is marked.
      out = tried.find((candidate) => valid(candidate)) ?? tried[0] ?? out;
    }
    const headers = { ...(base.headers ?? {}), ...page.headers };
    return { status: base.status, ...(Object.keys(headers).length > 0 ? { headers } : {}), body: { json: out } };
  };

  /* ---------------------------------------------------------------- respond */

  const respond = (request: WireRequest): Respond => {
    stats.answers += 1;
    const method = request.method.toUpperCase();
    const match = contract.route(method, request.path);
    if (match.kind === "none") {
      stats.unrouted += 1;
      return plain(404, "no_route", `${method} ${request.path} is not an operation of the contract`);
    }
    if (match.kind === "wrong-method") {
      stats.unrouted += 1;
      return plain(405, "method_not_allowed", `${request.path} takes ${match.allowed.join(", ")}`, { allow: match.allowed.join(", ") });
    }
    const operation = contract.operation(match.value);
    if (!operation) {
      stats.unrouted += 1;
      return plain(404, "no_route", `${method} ${request.path} is not an operation of the contract`);
    }

    // Any credential in a declared place is accepted: the stand-in checks where it is, not what it is.
    if (!readSecurity(operation, request).satisfied) {
      stats.rejected += 1;
      const declared = operation.responses.map((entry) => entry.status);
      return errorAnswer(operation, declared.includes(401) || !declared.includes(403) ? 401 : 403, "unauthorized", "the request carries no credential where the contract declares one");
    }

    const input: CaseInput = { path: {}, query: {}, headers: {}, cookies: {} };
    const problems: string[] = [];
    for (const param of operation.params) {
      const { decl } = param;
      const decoded = decodeParam(param, request, match.params);
      if (!decoded.ok) {
        problems.push(`the ${decl.in} parameter "${decl.wire}" cannot be read: ${decoded.detail}`);
        continue;
      }
      if (!decoded.present) {
        if (decl.required) problems.push(`the required ${decl.in} parameter "${decl.wire}" is missing`);
        continue;
      }
      const issues = param.schema.validate(decoded.value, "request");
      if (issues.length > 0) problems.push(`the ${decl.in} parameter "${decl.wire}" breaks its schema: ${describe(issues[0]!)}`);
      if (decl.in === "header") input.headers[decl.wire] = header(request, decl.wire) ?? "";
      else if (decl.in === "path") input.path[decl.wire] = decoded.value;
      else if (decl.in === "query") input.query[decl.wire] = decoded.value;
      else input.cookies[decl.wire] = decoded.value;
    }
    const declaredBody = operation.body;
    if (declaredBody && declaredBody.media.length > 0) {
      if (request.bodyBytes === 0) {
        if (declaredBody.required) problems.push("the required request body is missing");
      } else {
        const decoded = decodeBody(declaredBody.media, request);
        if (!decoded.ok) problems.push(`the request body cannot be read: ${decoded.detail}`);
        else {
          const issues = decoded.media.schema ? decoded.media.schema.validate(decoded.value, "request") : [];
          if (issues.length > 0) problems.push(`the request body breaks its schema: ${describe(issues[0]!)}`);
          input.body = decoded.value;
          input.mediaType = decoded.media.mediaType;
        }
      }
    }
    if (problems.length > 0) {
      stats.rejected += 1;
      return errorAnswer(operation, violationStatus(operation), "invalid_request", problems[0]!);
    }

    const role = state.roleOf(operation.key);
    const turn = state.tick();
    // A create gets its own seed, so two created records do not share every generated field; every other answer is a function of the request and the store.
    const made = exampleResponse(operation, input, role?.role === "create" ? state.seed * 1000 + turn : state.seed);
    if (!made.ok) {
      const status = operation.node.success?.status ?? operation.responses.map((entry) => entry.status).find((entry): entry is number => typeof entry === "number" && entry >= 200 && entry < 300) ?? 200;
      return marked(operation, { status, body: { json: {} } }, [{ keyword: "generate", schemaPointer: made.pointer, instancePath: "", message: made.reason }]);
    }
    const base = made.value;
    if (!role) return finish(operation, base);

    const { store } = role;
    const holes = holesOf(match.template).map((name) => match.params[name] ?? "");
    const notFound = (id: string): Respond => errorAnswer(operation, 404, "not_found", `no ${store.def.name} with ${store.def.idField} ${id}`);

    if (role.role === "list") return finish(operation, listAnswer(operation, base, store, request, input, holes));

    if (role.role === "create") {
      const body = jsonOf(base);
      const prefix = entityPrefix(body, store.def.idField);
      const template = readPath(body, prefix);
      const entity: Row = isRecord(template) ? (clone(template) as Row) : {};
      const schema = jsonMediaOf(operation, base.status)?.schema;
      const node = schema ? nodeAtPath(schema, prefix) : undefined;
      const declared = node && isRecord(flatNode(schema!, node).properties) ? new Set(Object.keys(flatNode(schema!, node).properties as object)) : undefined;
      if (isRecord(input.body)) {
        for (const [key, value] of Object.entries(input.body)) {
          // A request field the resource does not declare (a password, a nested command) is not part of the record.
          if (declared && !declared.has(key)) continue;
          entity[key] = clone(value as JsonValue);
        }
      }
      // No further id the schema allows: the create takes the place of the record that holds the one it has.
      const id = state.mintId(store) ?? entity[store.def.idField] ?? "";
      if (store.def.idDeclared || store.def.idField in entity || body === undefined) entity[store.def.idField] = id;
      const record: StoredRecord = { key: String(id), value: entity, ...(holes.length > 0 ? { scope: holes } : {}), seeded: false };
      const held = store.records.findIndex((entry) => entry.key === record.key);
      if (held >= 0) store.records.splice(held, 1, record);
      else store.records.push(record);
      let answer = withRecord(operation, base, store, record);
      const location = pickResponse(operation, base.status).response?.headers.find((entry) => entry.wire.toLowerCase() === "location");
      if (location) answer = { ...answer, headers: { ...(answer.headers ?? {}), location: `${request.path.replace(/\/+$/, "")}/${encodeURIComponent(String(id))}` } };
      return finish(operation, answer);
    }

    // get, update, remove: the last path value is the id; the values before it are the parents.
    const id = holes[holes.length - 1] ?? "";
    const parents = holes.slice(0, -1);
    const record = store.records.find((entry) => entry.key === id && (!entry.scope || entry.scope.every((value, index) => parents[index] === undefined || parents[index] === value)));
    if (!record) {
      stats.rejected += 1;
      return notFound(id);
    }
    if (role.role === "update") {
      const kept = record.value[store.def.idField];
      const next = isRecord(input.body) ? (deepMerge(record.value, input.body as JsonValue) as Row) : record.value;
      if (kept !== undefined) next[store.def.idField] = kept;
      record.value = next;
    }
    if (role.role === "remove") store.records.splice(store.records.indexOf(record), 1);
    return finish(operation, withRecord(operation, base, store, record, role.role === "remove"));
  };

  return {
    respond,
    stats: () => ({ ...stats }),
    failures: () => failures.map((failure) => ({ ...failure })),
  };
}
