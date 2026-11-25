/**
 * The lie catalog of the self-test (DESIGN 3.9, 4.11): data plus small transforms.
 *
 * A lie is one way a subject, or the API behind it, can be wrong while the run still looks like a
 * run: the request goes to another path, a body field is gone, the answer lost a field, the
 * returned value lost its rows. Each lie names the operations it can be planted on (`applies`) and
 * how the data changes (`plant`). No lie edits a subject.
 *
 * A lie must be something the contract forbids. Renaming a response field the schema does not
 * require is not a lie, so `applies` reads the raw schema before it says yes.
 *
 * Pure: no clock, no random number, no I/O.
 */
import type { ContractOperation, SchemaHandle } from "../contract/types.js";
import { queryPairs, queryText } from "../contract/params.js";
import { pickResponse } from "../contract/responses.js";
import { placementsOf } from "../contract/security.js";
import { isRecord } from "../source/json.js";
import type { SubjectCall } from "../subjects/types.js";
import { bodyJson, type WireRequest } from "../wirekit/exchange.js";
import type { Outcome } from "../wirekit/protocol.js";
import type { Respond } from "../wirekit/script.js";
import type { Lie, PlantContext, SentRequest } from "./types.js";

type Node = Readonly<Record<string, unknown>>;

/* ------------------------------------------------------------ small readers */

function success(respond: Respond): boolean {
  return respond.status >= 200 && respond.status < 300;
}

/** The first success answer of the call's script: what the subject gets when nothing lies. */
export function scriptedAnswer(call: Pick<SubjectCall, "script">): Respond | undefined {
  for (const step of call.script?.steps ?? []) {
    const found = step.respond.find(success);
    if (found) return found;
  }
  return undefined;
}

function jsonOf(respond: Respond | undefined): unknown {
  return respond?.body && "json" in respond.body ? respond.body.json : undefined;
}

function withJson(respond: Respond, value: unknown): Respond {
  return { ...respond, body: { json: value } };
}

function setBody(request: WireRequest, bytes: Buffer, contentType?: string): WireRequest {
  const headers = request.headers
    .filter(([name]) => contentType === undefined || name.toLowerCase() !== "content-type")
    .map(([name, value]): [string, string] => (name.toLowerCase() === "content-length" ? [name, String(bytes.length)] : [name, value]));
  if (contentType !== undefined) headers.push(["content-type", contentType]);
  return { ...request, headers, bodyBase64: bytes.toString("base64"), bodyBytes: bytes.length };
}

function jsonBody(request: WireRequest): Record<string, unknown> | undefined {
  const parsed = bodyJson(request);
  return parsed.ok && isRecord(parsed.value) ? parsed.value : undefined;
}

function without(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(record)) if (name !== key) out[name] = value;
  return out;
}

/** The path template of an operation key ("POST /v1/orders/{id}/items"), as segments. */
function templateSegments(operation: ContractOperation): string[] {
  const key: string = operation.key;
  return key.slice(key.indexOf(" ") + 1).split("/").filter((part) => part !== "");
}

const isHole = (segment: string): boolean => segment.includes("{");

/**
 * The request path with one segment replaced. The segment is addressed from the end of the
 * template, so a base path in front of the request path does not shift it.
 */
function replaceSegment(request: WireRequest, operation: ContractOperation, pick: (segment: string) => boolean, change: (value: string) => string): WireRequest | undefined {
  const template = templateSegments(operation);
  let at = template.length - 1;
  while (at >= 0 && !pick(template[at]!)) at -= 1;
  if (at < 0) return undefined;
  const fromEnd = template.length - at;
  const trailing = request.path.endsWith("/") && request.path.length > 1;
  const parts = request.path.split("/").filter((part) => part !== "");
  const index = parts.length - fromEnd;
  if (index < 0) return undefined;
  parts[index] = change(parts[index]!);
  return { ...request, path: `/${parts.join("/")}${trailing ? "/" : ""}` };
}

function otherId(value: string): string {
  const reversed = [...value].reverse().join("");
  return reversed !== value ? reversed : `${value}0`;
}

function needsCredential(operation: ContractOperation): boolean {
  return operation.security.some((alternative) => alternative.schemes.length > 0) && !operation.security.some((alternative) => alternative.schemes.length === 0);
}

function inputBody(call: SubjectCall): Record<string, unknown> | undefined {
  return isRecord(call.input.body) ? call.input.body : undefined;
}

const numeric = (value: unknown): boolean => typeof value === "number";

function jsonOnly(operation: ContractOperation): boolean {
  const media = operation.body?.media ?? [];
  return media.length > 0 && media.every((one) => one.kind === "json");
}

/* ---------------------------------------- where a response lie can be planted */

interface Place {
  /** Keys and row indexes from the body root to the object that holds the property. */
  path: Array<string | number>;
  name: string;
}

function typesOf(node: Node): string[] {
  const type = node.type;
  return typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((one): one is string => typeof one === "string") : [];
}

function nullable(node: Node): boolean {
  return node.nullable === true || node["x-nullable"] === true || typesOf(node).includes("null");
}

/** The schema of the success answer the script gives, when it is JSON with a raw schema. */
function answerSchema(operation: ContractOperation, respond: Respond | undefined): SchemaHandle | undefined {
  if (!respond) return undefined;
  return pickResponse(operation, respond.status).response?.media.find((media) => media.kind === "json")?.schema;
}

/**
 * The first property of the answer that `want` accepts: in the body object itself, else in the
 * first row when the body is a list, else in the first row of the first list the body holds.
 */
function findPlace(body: unknown, schema: SchemaHandle, want: (value: unknown, property: Node, required: boolean) => boolean): Place | undefined {
  const inObject = (value: unknown, node: Node, path: Array<string | number>): Place | undefined => {
    if (!isRecord(value) || !isRecord(node.properties)) return undefined;
    const required = Array.isArray(node.required) ? node.required : [];
    for (const [name, raw] of Object.entries(node.properties)) {
      if (!(name in value)) continue;
      if (want(value[name], schema.deref(raw), required.includes(name))) return { path, name };
    }
    return undefined;
  };
  const inRows = (value: unknown, node: Node, path: Array<string | number>): Place | undefined => {
    if (!Array.isArray(value) || value.length === 0) return undefined;
    return inObject(value[0], schema.deref(node.items), [...path, 0]);
  };
  const root = schema.node();
  const own = inObject(body, root, []) ?? inRows(body, root, []);
  if (own) return own;
  if (isRecord(body) && isRecord(root.properties)) {
    for (const [name, raw] of Object.entries(root.properties)) {
      const found = inRows(body[name], schema.deref(raw), [name]);
      if (found) return found;
    }
  }
  return undefined;
}

/** A deep copy of `body` with the object at `place.path` replaced by `change(object)`. */
function editAt(body: unknown, place: Place, change: (holder: Record<string, unknown>) => Record<string, unknown>): unknown {
  const copy = structuredClone(body);
  if (place.path.length === 0) return isRecord(copy) ? change(copy) : copy;
  let at: unknown = copy;
  for (const step of place.path.slice(0, -1)) at = (at as Record<string | number, unknown>)[step];
  const last = place.path.at(-1)!;
  const holder = (at as Record<string | number, unknown>)[last];
  if (isRecord(holder)) (at as Record<string | number, unknown>)[last] = change(holder);
  return copy;
}

const requiredField = (_value: unknown, _property: Node, required: boolean): boolean => required;

function scalarOfDeclaredType(value: unknown, property: Node): boolean {
  const types = typesOf(property);
  if (types.length !== 1) return false;
  if (typeof value === "string") return types[0] === "string";
  if (typeof value === "number") return types[0] === "integer" || types[0] === "number";
  if (typeof value === "boolean") return types[0] === "boolean";
  return false;
}

function notNullable(value: unknown, property: Node): boolean {
  return value !== null && typesOf(property).length > 0 && !nullable(property);
}

function responseLie(want: (value: unknown, property: Node, required: boolean) => boolean, change: (holder: Record<string, unknown>, name: string) => Record<string, unknown>) {
  return {
    applies(operation: ContractOperation, call: SubjectCall): boolean {
      const answer = scriptedAnswer(call);
      const schema = answerSchema(operation, answer);
      return schema !== undefined && findPlace(jsonOf(answer), schema, want) !== undefined;
    },
    rewrite(respond: Respond, ctx: PlantContext): Respond | undefined {
      if (!success(respond)) return respond;
      const schema = answerSchema(ctx.operation, respond);
      const body = jsonOf(respond);
      const place = schema ? findPlace(body, schema, want) : undefined;
      if (!place) return undefined;
      return withJson(respond, editAt(body, place, (holder) => change(holder, place.name)));
    },
  };
}

function renamed(holder: Record<string, unknown>, name: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(holder)) out[key === name ? `${name}_renamed` : key] = value;
  return out;
}

function retyped(holder: Record<string, unknown>, name: string): Record<string, unknown> {
  const value = holder[name];
  return { ...holder, [name]: typeof value === "string" ? 7 : String(value) };
}

/** A success status the operation does not declare, or undefined when it declares a range or a default that covers them all. */
function undeclaredSuccess(operation: ContractOperation, not: number): number | undefined {
  return [202, 203, 200, 201].find((status) => status !== not && pickResponse(operation, status).via === "none");
}

/* ------------------------------------------- where a result lie can be planted */

/** The first list of the returned value: the value itself, or a property of it. */
function rowsOf(value: unknown): { key?: string; rows: unknown[] } | undefined {
  if (Array.isArray(value)) return { rows: value };
  if (isRecord(value)) for (const [key, held] of Object.entries(value)) if (Array.isArray(held)) return { key, rows: held };
  return undefined;
}

function withRows(value: unknown, key: string | undefined, rows: unknown[]): unknown {
  return key === undefined ? rows : { ...(value as Record<string, unknown>), [key]: rows };
}

function changedId(value: unknown): unknown {
  if (typeof value === "string" && value !== "") return otherId(value);
  if (typeof value === "number") return value + 1;
  return undefined;
}

/** The returned value with its id changed: the value's own id, else the id of its first row. */
function withOtherId(value: unknown): unknown {
  if (isRecord(value) && changedId(value.id) !== undefined) return { ...value, id: changedId(value.id) };
  const list = rowsOf(value);
  const first = list?.rows[0];
  if (list && isRecord(first) && changedId(first.id) !== undefined) return withRows(value, list.key, [{ ...first, id: changedId(first.id) }, ...list.rows.slice(1)]);
  return undefined;
}

function resultLie(change: (value: unknown) => unknown) {
  return (outcome: Outcome): Outcome | undefined => {
    if (outcome.kind !== "value") return undefined;
    const next = change(outcome.value);
    if (next === undefined) return undefined;
    // An iterate call also reports its rows as `items`; a lie about the value is a lie about them too.
    const items = outcome.items !== undefined ? (change(outcome.items) as unknown[] | undefined) : undefined;
    return { ...outcome, value: next, ...(Array.isArray(items) ? { items } : {}) };
  };
}

function answersObjectWithId(call: SubjectCall): boolean {
  return withOtherId(jsonOf(scriptedAnswer(call))) !== undefined;
}

/* ----------------------------------------------------------------- catalog */

const one = (sent: SentRequest, request: WireRequest | undefined): SentRequest[] | undefined => (request ? [{ ...sent, request }] : undefined);

const RENAME = responseLie(requiredField, renamed);
const RETYPE = responseLie(scalarOfDeclaredType, retyped);
const NULLED = responseLie(notNullable, (holder, name) => ({ ...holder, [name]: null }));

export const LIES: readonly Lie[] = [
  {
    id: "request-wrong-route",
    class: "wrong-route",
    point: "request",
    describe: "the request goes to a path the spec does not have (the last fixed segment is renamed)",
    applies: (operation) => templateSegments(operation).some((segment) => !isHole(segment)),
    plant: { point: "request", rewrite: (sent, ctx) => one(sent, replaceSegment(sent.request, ctx.operation, (segment) => !isHole(segment), (value) => `${value}-renamed`)) },
  },
  {
    id: "request-wrong-id",
    class: "wrong-id",
    point: "request",
    describe: "the request addresses another record (the last path id is changed)",
    applies: (operation) => templateSegments(operation).some(isHole),
    plant: { point: "request", rewrite: (sent, ctx) => one(sent, replaceSegment(sent.request, ctx.operation, isHole, otherId)) },
  },
  {
    id: "request-dropped-field",
    class: "dropped-body-field",
    point: "request",
    describe: "a field of the JSON body the caller gave is not sent",
    applies: (operation, call) => jsonOnly(operation) && Object.values(inputBody(call) ?? {}).some((value) => !numeric(value) && value !== null),
    plant: {
      point: "request",
      rewrite(sent) {
        const body = jsonBody(sent.request);
        const key = body ? Object.keys(body).find((name) => !numeric(body[name]) && body[name] !== null) : undefined;
        if (!body || key === undefined) return undefined;
        return one(sent, setBody(sent.request, Buffer.from(JSON.stringify(without(body, key)), "utf8")));
      },
    },
  },
  {
    id: "request-dropped-amount",
    class: "dropped-amount",
    point: "request",
    describe: "a number of the JSON body the caller gave (an amount, a quantity) is not sent",
    applies: (operation, call) => jsonOnly(operation) && Object.values(inputBody(call) ?? {}).some(numeric),
    plant: {
      point: "request",
      rewrite(sent) {
        const body = jsonBody(sent.request);
        const key = body ? Object.keys(body).find((name) => numeric(body[name])) : undefined;
        if (!body || key === undefined) return undefined;
        return one(sent, setBody(sent.request, Buffer.from(JSON.stringify(without(body, key)), "utf8")));
      },
    },
  },
  {
    id: "request-double-send",
    class: "double-send",
    point: "request",
    describe: "a request that is not safe to repeat is sent twice, with nothing having failed",
    applies: (operation) => operation.safety === "unsafe",
    plant: { point: "request", rewrite: (sent) => [sent, sent] },
  },
  {
    id: "request-keyless-retry",
    class: "keyless-retry",
    point: "request",
    describe: "a request that is not safe to repeat is sent again after a 503, with no idempotency key",
    applies: (operation) => operation.safety === "unsafe",
    plant: {
      point: "request",
      rewrite(sent, ctx) {
        const key = (ctx.operation.node.retry.idempotencyHeader?.value ?? "idempotency-key").toLowerCase();
        const request = { ...sent.request, headers: sent.request.headers.filter(([name]) => name.toLowerCase() !== key) };
        return [{ request, answer: { status: 503, body: { json: { error: "unavailable" } } } }, { ...sent, request }];
      },
    },
  },
  {
    id: "request-missing-auth",
    class: "missing-auth",
    point: "request",
    describe: "the credential the spec asks for is not sent",
    applies: needsCredential,
    plant: {
      point: "request",
      rewrite(sent, ctx) {
        const placements = ctx.operation.security.flatMap(placementsOf);
        const headerNames = new Set(placements.filter((placement) => placement.in === "header").map((placement) => placement.name.toLowerCase()));
        if (placements.some((placement) => placement.in === "cookie")) headerNames.add("cookie");
        const queryNames = new Set(placements.filter((placement) => placement.in === "query").map((placement) => placement.name));
        const headers = sent.request.headers.filter(([name]) => !headerNames.has(name.toLowerCase()));
        const pairs = queryPairs(sent.request.query);
        const kept = sent.request.query.split("&").filter((_entry, index) => !queryNames.has(pairs[index]?.[0] ?? ""));
        const query = sent.request.query === "" ? "" : kept.join("&");
        if (headers.length === sent.request.headers.length && query === sent.request.query) return undefined;
        return one(sent, { ...sent.request, headers, query });
      },
    },
  },
  {
    id: "request-body-as-form",
    class: "wrong-encoding",
    point: "request",
    describe: "a JSON body is sent as a urlencoded form",
    applies: (operation, call) => jsonOnly(operation) && Object.keys(inputBody(call) ?? {}).length > 0,
    plant: {
      point: "request",
      rewrite(sent) {
        const body = jsonBody(sent.request);
        if (!body || Object.keys(body).length === 0) return undefined;
        const rows = Object.entries(body).map(([name, value]): [string, string] => [encodeURIComponent(name), encodeURIComponent(typeof value === "string" ? value : JSON.stringify(value))]);
        return one(sent, setBody(sent.request, Buffer.from(queryText(rows), "utf8"), "application/x-www-form-urlencoded"));
      },
    },
  },
  {
    id: "request-query-flattened",
    class: "wrong-encoding",
    point: "request",
    describe: "a query list sent as repeated keys is joined into one comma-separated value",
    applies: (_operation, call) => Object.values(call.input.query).some((value) => Array.isArray(value) && value.length > 1),
    plant: {
      point: "request",
      rewrite(sent) {
        const entries = sent.request.query.split("&").filter((entry) => entry !== "").map((entry) => [entry.slice(0, entry.indexOf("=") < 0 ? entry.length : entry.indexOf("=")), entry.indexOf("=") < 0 ? "" : entry.slice(entry.indexOf("=") + 1)] as [string, string]);
        const repeated = entries.find(([name], index) => entries.findIndex(([other]) => other === name) !== index)?.[0];
        if (repeated === undefined) return undefined;
        const joined = entries.filter(([name]) => name === repeated).map(([, value]) => value).join(",");
        const first = entries.findIndex(([name]) => name === repeated);
        const rows = entries.flatMap(([name, value], index): Array<[string, string]> => (name !== repeated ? [[name, value]] : index === first ? [[name.replace(/(%5B%5D|\[\])$/i, ""), joined]] : []));
        return one(sent, { ...sent.request, query: queryText(rows) });
      },
    },
  },
  {
    id: "response-renamed-field",
    class: "response-rename",
    point: "response",
    describe: "the answer carries a required field under another name",
    applies: RENAME.applies,
    plant: { point: "response", rewrite: RENAME.rewrite },
  },
  {
    id: "response-retyped-field",
    class: "response-type",
    point: "response",
    describe: "a field of the answer has another JSON type than the spec declares",
    applies: RETYPE.applies,
    plant: { point: "response", rewrite: RETYPE.rewrite },
  },
  {
    id: "response-null-field",
    class: "response-null",
    point: "response",
    describe: "a field of the answer the spec does not allow to be null is null",
    applies: NULLED.applies,
    plant: { point: "response", rewrite: NULLED.rewrite },
  },
  {
    id: "response-removed-route",
    class: "removed-route",
    point: "response",
    describe: "a route that takes no id answers 404: the API does not serve it",
    applies: (operation, call) => !templateSegments(operation).some(isHole) && scriptedAnswer(call) !== undefined,
    plant: { point: "response", rewrite: (respond) => (success(respond) ? { status: 404, body: { json: { error: "not_found", message: "no such route" } } } : respond) },
  },
  {
    id: "response-status-changed",
    class: "status-change",
    point: "response",
    describe: "the answer comes with a success status the spec does not declare",
    applies: (operation, call) => {
      const answer = scriptedAnswer(call);
      return answer !== undefined && undeclaredSuccess(operation, answer.status) !== undefined;
    },
    plant: {
      point: "response",
      rewrite(respond, ctx) {
        if (!success(respond)) return respond;
        const status = undeclaredSuccess(ctx.operation, respond.status);
        return status === undefined ? undefined : { ...respond, status };
      },
    },
  },
  {
    id: "result-wrong-id",
    class: "wrong-id",
    point: "result",
    describe: "the value the caller gets back names another record than the answer did",
    applies: (_operation, call) => answersObjectWithId(call),
    plant: { point: "result", rewrite: resultLie(withOtherId) },
  },
  {
    id: "result-dropped-rows",
    class: "dropped-rows",
    point: "result",
    describe: "the value the caller gets back holds fewer rows than the answer did",
    applies: (_operation, call) => (rowsOf(jsonOf(scriptedAnswer(call)))?.rows.length ?? 0) > 0,
    plant: {
      point: "result",
      rewrite: resultLie((value) => {
        const list = rowsOf(value);
        return list && list.rows.length > 0 ? withRows(value, list.key, list.rows.slice(0, -1)) : undefined;
      }),
    },
  },
  {
    id: "result-empty",
    class: "empty-result",
    point: "result",
    describe: "the value the caller gets back is an empty object, whatever the answer held",
    applies: (_operation, call) => {
      const body = jsonOf(scriptedAnswer(call));
      return (isRecord(body) && Object.keys(body).length > 0) || (Array.isArray(body) && body.length > 0);
    },
    plant: { point: "result", rewrite: resultLie((value) => ((isRecord(value) && Object.keys(value).length > 0) || (Array.isArray(value) && value.length > 0) ? {} : undefined)) },
  },
];
