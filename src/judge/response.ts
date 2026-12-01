/**
 * The response half of the judge: stages 6 to 8 of DESIGN 4.4 over one recorded response.
 *
 * status, content type, response body. The three status rules that need a live target
 * (LS-API-ROUTE-MISSING, LS-API-AUTH-REQUIRED, LS-API-REJECTS-VALID) read `ctx.control` and
 * `ctx.built`; on the stand-in they are never raised, because the stand-in's answers are ours.
 *
 * Pure, like request.ts.
 */
import { header, type Exchange } from "../wirekit/exchange.js";
import { isRecord } from "../source/json.js";
import { escapePointerPart } from "../source/pointers.js";
import type { JsonPointer } from "../source/pointers.js";
import type { PaginationScheme, ValuePath } from "../graph/types.js";
import { REFUSED_HEADER, REFUSED_STATUS } from "../contract/marks.js";
import { decodeBody } from "../contract/params.js";
import { pickResponse } from "../contract/responses.js";
import type { ContractOperation, ContractResponse, SchemaHandle } from "../contract/types.js";
import { groupSchemaIssues, jsonType, pair, schemaWords, short } from "./request.js";
import type { JudgeContext, JudgeStage, RawIssue, StageState } from "./types.js";

export type ResponseStage = Extract<JudgeStage, "status" | "content-type" | "response-body">;

export interface ResponseJudgement {
  issues: RawIssue[];
  stages: Record<ResponseStage, StageState>;
}

const MAX_UNDECLARED = 20;
const MAX_DEPTH = 6;
/** A 4xx that says the request was not acceptable. 401, 403, 404, 405 have their own rules; 408, 409 and 429 are about state and load. */
const REJECTS = (status: number): boolean => status >= 400 && status < 500 && ![401, 403, 404, 405, 408, 409, 429].includes(status);

/** True when a proxy refusal stands where a response would be: 599 with x-lockstep-refused. Never judged. */
export function isRefusal(exchange: Exchange): boolean {
  return exchange.response?.status === REFUSED_STATUS && header(exchange.response, REFUSED_HEADER) !== undefined;
}

/** Every path id of the call came from this target (the value pool), or the route has none. */
function pathIdsKnown(operation: ContractOperation, ctx: JudgeContext): boolean {
  const path = operation.params.filter((param) => param.decl.in === "path");
  return path.every((param) => {
    const pointer = `/path/${escapePointerPart(param.decl.wire)}`;
    return ctx.built.fromPool.some((entry) => entry === pointer || entry === "/path" || entry.startsWith(`${pointer}/`));
  });
}

function needsNoCredential(operation: ContractOperation): boolean {
  return operation.security.length === 0 || operation.security.some((alternative) => alternative.schemes.length === 0);
}

function read(root: unknown, path: ValuePath): { found: boolean; value?: unknown } {
  let current: unknown = root;
  for (const part of path) {
    if (Array.isArray(current) && typeof part === "number" && part >= 0 && part < current.length) current = current[part];
    else if (isRecord(current) && Object.hasOwn(current, String(part))) current = current[String(part)];
    else return { found: false };
  }
  return { found: true, value: current };
}

const dotted = (path: ValuePath): string => (path.length ? path.join(".") : "the body");
const bodyPointer = (path: ValuePath): string => path.map((part) => `/${escapePointerPart(String(part))}`).join("");

interface PageField {
  path: ValuePath;
  /** JSON types a pager can use for this field. */
  types: readonly string[];
  /** The field must be there on every page. */
  mustExist: boolean;
  role: string;
}

function pageFields(scheme: PaginationScheme, itemsPath: ValuePath): PageField[] {
  const out: PageField[] = [{ path: itemsPath, types: ["array"], mustExist: true, role: "the item list" }];
  if (scheme.kind === "cursor") {
    if (scheme.nextPath.length) out.push({ path: scheme.nextPath, types: ["string", "integer", "null"], mustExist: false, role: "the next cursor" });
    if (scheme.donePath?.length) out.push({ path: scheme.donePath, types: ["boolean"], mustExist: false, role: "the done flag" });
  } else if (scheme.kind === "afterId") {
    out.push({ path: scheme.hasMorePath, types: ["boolean"], mustExist: true, role: "the has-more flag" });
  } else if (scheme.kind === "page") {
    if (scheme.terminal !== "emptyPage") {
      out.push({ path: scheme.terminal.totalPagesPath, types: ["integer"], mustExist: false, role: "the page count" });
      if ("currentPath" in scheme.terminal) out.push({ path: scheme.terminal.currentPath, types: ["integer"], mustExist: false, role: "the current page" });
    }
  } else if (scheme.kind === "offset") {
    if (scheme.totalPath?.length) out.push({ path: scheme.totalPath, types: ["integer"], mustExist: false, role: "the total" });
  } else if (scheme.kind === "nextUrl") {
    out.push({ path: scheme.nextPath, types: ["string", "null"], mustExist: false, role: "the next URL" });
  }
  return out;
}

/** True when the schema declares a node at `path` by plain `properties` and `items` steps ($refs followed). */
function declaredAt(handle: SchemaHandle, path: ValuePath): boolean {
  let node = handle.node();
  for (const part of path) {
    const next = typeof part === "number" ? node.items : isRecord(node.properties) ? node.properties[String(part)] : undefined;
    if (!isRecord(next)) return false;
    node = handle.deref(next);
  }
  return path.length > 0;
}

/**
 * Properties the wire carries that an object schema with a property list, and no word about other
 * properties, does not name. A closed schema is not walked here: the validator reports it. A node
 * that composes (allOf, anyOf, oneOf) or allows patterns is skipped, because the list in
 * `properties` is then not the whole story.
 */
function undeclaredFields(handle: SchemaHandle, value: unknown, emit: (path: string, name: string, pointer: JsonPointer) => void): void {
  let count = 0;
  const seen = new Set<string>();
  const walk = (node: Readonly<Record<string, unknown>>, at: unknown, path: string, pointer: string, depth: number): void => {
    if (count >= MAX_UNDECLARED || depth > MAX_DEPTH) return;
    if (Array.isArray(at)) {
      const items = isRecord(node.items) ? handle.deref(node.items) : undefined;
      // Every element has the same schema: the first one that is an object stands for the list.
      const first = at.findIndex((entry) => isRecord(entry) || Array.isArray(entry));
      if (items && first !== -1) walk(items, at[first], `${path}/${first}`, `${pointer}/items`, depth + 1);
      return;
    }
    if (!isRecord(at)) return;
    const properties = isRecord(node.properties) ? node.properties : undefined;
    if (!properties) return;
    const open = node.additionalProperties === undefined && node.patternProperties === undefined && node.unevaluatedProperties === undefined && node.allOf === undefined && node.anyOf === undefined && node.oneOf === undefined && node.discriminator === undefined;
    for (const name of Object.keys(at).sort()) {
      if (Object.hasOwn(properties, name)) {
        walk(handle.deref(properties[name]), at[name], `${path}/${escapePointerPart(name)}`, `${pointer}/properties/${escapePointerPart(name)}`, depth + 1);
      } else if (open && count < MAX_UNDECLARED) {
        const key = `${pointer}|${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        count += 1;
        emit(`${path}/${escapePointerPart(name)}`, name, pointer as JsonPointer);
      }
    }
  };
  walk(handle.node(), value, "", handle.pointer, 0);
}

/**
 * @param requestFailed a request stage failed. An error answer to a request that broke the contract
 *   says nothing about the API, so the three stages are skipped for a status of 400 or above.
 */
export function judgeResponse(exchange: Exchange, operation: ContractOperation, ctx: JudgeContext, requestFailed: boolean): ResponseJudgement {
  const stages: Record<ResponseStage, StageState> = { status: "not-applicable", "content-type": "not-applicable", "response-body": "not-applicable" };
  const issues: RawIssue[] = [];
  const response = exchange.response;
  if (!response) return { issues, stages };
  const status = response.status;
  if (requestFailed && status >= 400) return { issues, stages: { status: "skipped", "content-type": "skipped", "response-body": "skipped" } };
  const push = (stage: ResponseStage, issue: Omit<RawIssue, "stage" | "side" | "operationKey" | "exchange" | "responseStatus">): void => {
    issues.push({ ...issue, stage, side: "response", operationKey: operation.key, exchange: exchange.seq, responseStatus: status });
    stages[stage] = "fail";
  };
  const skipRest = (): ResponseJudgement => {
    stages["content-type"] = "skipped";
    stages["response-body"] = "skipped";
    return { issues, stages };
  };

  /* ---- 6 status */
  stages.status = "pass";
  const live = ctx.target.kind !== "stand-in";
  const route = `${operation.node.route.method.toUpperCase()} ${operation.node.route.path}`;
  if (live && (status === 404 || status === 405) && pathIdsKnown(operation, ctx)) {
    push("status", { code: "LS-API-ROUTE-MISSING", kind: "route-missing", at: { in: "status", name: String(status) }, schemaPointer: operation.node.pointer, ...pair(`${route} is served`, `HTTP ${status}`) });
    return skipRest();
  }
  if (live && (status === 401 || status === 403) && needsNoCredential(operation)) {
    push("status", { code: "LS-API-AUTH-REQUIRED", kind: "auth-required", at: { in: "status", name: String(status) }, schemaPointer: operation.node.pointer, ...pair(`${route} answers without a credential`, `HTTP ${status}`) });
    return skipRest();
  }
  if (live && REJECTS(status) && !requestFailed && (ctx.control?.kind === "rejected" || ctx.subject.target === "control")) {
    push("status", { code: "LS-API-REJECTS-VALID", kind: "rejects-valid", at: { in: "status", name: String(status) }, schemaPointer: operation.node.pointer, ...pair("the contract-valid request is accepted", `HTTP ${status}`) });
  }
  const picked = pickResponse(operation, status);
  if (!picked.response) {
    const declared = operation.responses.map((entry) => String(entry.status)).join(" | ") || "no status";
    push("status", { code: "LS-RES-STATUS-UNDECLARED", kind: "status-undeclared", at: { in: "status", name: String(status) }, schemaPointer: operation.node.pointer, ...pair(`status ${declared}`, `status ${status}`) });
    return skipRest();
  }
  const declared: ContractResponse = picked.response;

  /* ---- 7 content type */
  const method = exchange.request.method.toUpperCase();
  const hasBody = response.bodyBytes > 0;
  const bodyless = method === "HEAD" || status === 204 || status === 304 || (status >= 100 && status < 200);
  let decoded: ReturnType<typeof decodeBody> | undefined;
  if (declared.media.length === 0 || bodyless) {
    // The spec declares no body for this status, or HTTP gives it none: there is nothing to judge a body against.
    stages["content-type"] = "not-applicable";
  } else if (!hasBody) {
    stages["content-type"] = "not-applicable";
  } else {
    stages["content-type"] = "pass";
    decoded = decodeBody(declared.media, response);
    if (!decoded.ok && decoded.reason !== "malformed") {
      push("content-type", {
        code: "LS-RES-CONTENT-TYPE",
        kind: "response-content-type",
        at: { in: "content-type", name: "content-type" },
        schemaPointer: declared.pointer,
        ...pair(declared.media.map((media) => media.mediaType).join(" or "), header(response, "content-type")?.trim() || "no Content-Type header"),
      });
    }
  }

  /* ---- 8 response body */
  stages["response-body"] = "pass";
  for (const wanted of declared.headers) {
    if (!wanted.required || header(response, wanted.wire) !== undefined) continue;
    push("response-body", { code: "LS-RES-HEADER-MISSING", kind: "response-header-missing", at: { in: "header", name: wanted.wire.toLowerCase() }, schemaPointer: declared.pointer, keyword: "required", ...pair(`response header ${wanted.wire}`, `no header ${wanted.wire}`) });
  }
  if (declared.media.length === 0 || bodyless) {
    if (declared.headers.length === 0) stages["response-body"] = "not-applicable";
    return { issues, stages };
  }
  if (!hasBody) {
    const media = declared.media.find((entry) => entry.schema !== undefined);
    if (media && status >= 200 && status < 300) {
      push("response-body", { code: "LS-RES-SCHEMA", kind: "response-schema", at: { in: "body" }, schemaPointer: media.schema!.pointer, keyword: "body", ...pair(`a ${media.mediaType} body`, "an empty body") });
    }
    return { issues, stages };
  }
  if (!decoded || !decoded.ok) {
    if (decoded && decoded.reason === "malformed") {
      push("response-body", { code: "LS-RES-SCHEMA", kind: "response-schema", at: { in: "body" }, schemaPointer: declared.pointer, keyword: "malformed", ...pair(`a readable ${header(response, "content-type")?.split(";")[0]?.trim() ?? "declared"} body`, short(decoded.detail, 120)) });
    } else if (!issues.some((issue) => issue.stage === "response-body")) stages["response-body"] = "skipped";
    return { issues, stages };
  }
  const media = decoded.media;
  const value = decoded.value;
  const judgeable = media.kind === "json" || (media.kind === "other" && !(value instanceof Uint8Array) && typeof value !== "string");
  if (media.schema && judgeable) {
    for (const found of groupSchemaIssues(media.schema.validate(value, "response"))) {
      const words = schemaWords(found, value);
      const writeOnly = found.keyword === "writeOnly";
      push("response-body", {
        code: writeOnly ? "LS-RES-WRITEONLY-RETURNED" : "LS-RES-SCHEMA",
        kind: writeOnly ? "writeonly-returned" : "response-schema",
        at: { in: "body", ...(words.name !== undefined ? { name: words.name } : {}), pointer: words.path },
        schemaPointer: found.schemaPointer,
        keyword: found.keyword,
        ...(words.expected !== undefined ? { expected: words.expected, observed: words.observed } : {}),
      });
    }
    // The stand-in answers with the spec's own example, which may hold more than an open schema names:
    // that says nothing about an API, so undeclared fields are read only from a real answer.
    if (ctx.target.responseBlame !== "standin") undeclaredFields(media.schema, value, (path, name, pointer) => {
      push("response-body", { code: "LS-RES-FIELD-UNDECLARED", kind: "response-field-undeclared", at: { in: "body", name, pointer: path }, schemaPointer: pointer, keyword: "properties", ...pair(`no property ${name}`, `property ${name} is returned`) });
    });
  }
  const pagination = operation.node.pagination;
  if (pagination && judgeable && status >= 200 && status < 300) {
    for (const field of pageFields(pagination.value.scheme, pagination.value.itemsPath)) {
      const at = read(value, field.path);
      const type = at.found ? jsonType(at.value) : "nothing";
      if (!at.found && !field.mustExist) continue;
      if (at.found && field.types.includes(type)) continue;
      // A field the response schema declares, holding a value that schema accepts: where the
      // pagination fact and the declared type disagree, the schema is the contract.
      const pointer = bodyPointer(field.path);
      const brokeSchema = issues.some((issue) => issue.code === "LS-RES-SCHEMA" && (issue.at.pointer === pointer || issue.at.pointer?.startsWith(`${pointer}/`)));
      if (at.found && media.schema && declaredAt(media.schema, field.path) && !brokeSchema) continue;
      push("response-body", {
        code: "LS-RES-PAGINATION",
        kind: "pagination-field",
        at: { in: "body", name: dotted(field.path), pointer: bodyPointer(field.path) },
        schemaPointer: pagination.pointer,
        keyword: at.found ? "type" : "required",
        ...pair(`${field.role} at ${dotted(field.path)} as ${field.types.join(" or ")}`, at.found ? `${type} ${short(at.value, 40)}` : `no ${dotted(field.path)}`),
      });
    }
  }
  return { issues, stages };
}
