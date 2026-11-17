// Postman Collection v2.1 in. A collection is a list of requests, often with
// saved example responses: requests give routes, parameters and bodies; saved
// responses give response schemas. Folders, collection and folder variables,
// :id path variables, {{var}} placeholders and inherited auth blocks are read
// the way Postman resolves them.
// Format: https://schema.postman.com/json/collection/v2.1.0/collection.json
import type { Exchange, ExchangeBody, ObservedAuth } from "./types.js";
import { REDACTED, redactBody, redactHeaders, redactUrl, type RedactOptions } from "./redact.js";
import { isSecretField } from "./secrets.js";

export class PostmanError extends Error {}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (isRecord(value) && typeof value.content === "string") return value.content;
  return undefined;
}

/** A placeholder origin for a collection whose base URL variable has no value. */
export const UNKNOWN_ORIGIN = "https://api.example.invalid";

type Variables = Map<string, string>;

function readVariables(list: unknown, into: Variables): Variables {
  const next = new Map(into);
  if (!Array.isArray(list)) return next;
  for (const item of list) {
    if (!isRecord(item) || item.disabled === true) continue;
    const key = typeof item.key === "string" ? item.key : typeof item.id === "string" ? item.id : undefined;
    if (!key) continue;
    if (item.value === undefined || item.value === null || item.value === "") continue;
    next.set(key, String(item.value));
  }
  return next;
}

/** Resolve {{name}}; unknown names are left as {{name}} for the caller to decide. */
function resolve(value: string, variables: Variables, depth = 0): string {
  if (depth > 5) return value;
  const out = value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, name: string) => variables.get(name) ?? whole);
  return out !== value && out.includes("{{") ? resolve(out, variables, depth + 1) : out;
}

const LITERAL_VARIABLE = /version|base|host|url|domain|server|env/i;

/** A variable whose name says it holds a credential: botToken, apiKey, clientSecret, password. */
function secretVariable(name: string): boolean {
  return isSecretField(name) || /token|secret|password|passwd|credential|api_?key|auth/i.test(name);
}

/** Values of every secret-named variable in scope, so they are scrubbed wherever the request used them. */
function secretValues(variables: Variables): string[] {
  return [...variables.entries()].filter(([name, value]) => value && secretVariable(name)).map(([, value]) => value);
}

interface BuiltUrl {
  url: string;
  template?: string;
  unknownBase?: string;
}

function segmentsOf(path: unknown): string[] {
  if (typeof path === "string") return path.split("/").filter(Boolean);
  if (!Array.isArray(path)) return [];
  return path.map((segment) => (typeof segment === "string" ? segment : isRecord(segment) && typeof segment.value === "string" ? segment.value : "")).filter(Boolean);
}

function buildUrl(rawUrl: unknown, variables: Variables): BuiltUrl | undefined {
  let base = "";
  let segments: string[] = [];
  let query: Array<{ key: string; value: string }> = [];
  const pathValues = new Map<string, string>();
  if (typeof rawUrl === "string") {
    const raw = rawUrl.trim();
    const [beforeQuery = "", queryText] = raw.split(/\?(.*)/s);
    const match = /^((?:https?:\/\/)?[^/]+)(\/.*)?$/i.exec(beforeQuery);
    base = match?.[1] ?? "";
    segments = (match?.[2] ?? "").split("/").filter(Boolean);
    if (queryText) query = queryText.split("&").filter(Boolean).map((pair) => ({ key: decodeURIComponent(pair.split("=")[0] ?? ""), value: decodeURIComponent(pair.split("=").slice(1).join("=")) }));
  } else if (isRecord(rawUrl)) {
    const host = Array.isArray(rawUrl.host) ? rawUrl.host.map(String).join(".") : typeof rawUrl.host === "string" ? rawUrl.host : undefined;
    if (host !== undefined) {
      const protocol = typeof rawUrl.protocol === "string" ? rawUrl.protocol.replace(/:$/, "") : "";
      const port = typeof rawUrl.port === "string" && rawUrl.port ? `:${rawUrl.port}` : "";
      base = `${protocol ? `${protocol}://` : ""}${host}${port}`;
      segments = segmentsOf(rawUrl.path);
    } else if (typeof rawUrl.raw === "string") {
      return buildUrl(rawUrl.raw, readVariables(rawUrl.variable, variables));
    } else {
      return undefined;
    }
    if (Array.isArray(rawUrl.query)) {
      // A disabled query parameter is still a documented parameter; it just had no value in this request.
      query = rawUrl.query.filter(isRecord).filter((item) => typeof item.key === "string" && item.key).map((item) => ({ key: String(item.key), value: item.value == null ? "" : String(item.value) }));
    }
    if (Array.isArray(rawUrl.variable)) {
      for (const item of rawUrl.variable) if (isRecord(item) && typeof item.key === "string" && item.value != null && item.value !== "") pathValues.set(item.key, String(item.value));
    }
  } else {
    return undefined;
  }
  let resolvedBase = resolve(base, variables);
  let unknownBase: string | undefined;
  if (resolvedBase.includes("{{") || !resolvedBase) {
    unknownBase = base || "(none)";
    resolvedBase = UNKNOWN_ORIGIN;
  }
  if (!/^https?:\/\//i.test(resolvedBase)) resolvedBase = `https://${resolvedBase}`;
  // A base URL variable often carries a path (https://api.example.com/v1); it belongs to the route.
  const baseUrl = new URL(resolvedBase);
  const baseSegments = baseUrl.pathname.split("/").filter(Boolean);
  const concrete: string[] = [...baseSegments];
  const template: string[] = [...baseSegments];
  let templated = false;
  for (const segment of segments) {
    const colon = /^:([A-Za-z_][A-Za-z0-9_.-]*)$/.exec(segment);
    const whole = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(segment);
    // A secret variable anywhere in a segment (bot{{botToken}}) makes the whole segment a hole,
    // and its value never enters the URL.
    const secret = [...segment.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((match) => match[1]!).find(secretVariable);
    if (secret) {
      concrete.push(variables.get(secret) ? REDACTED : `{${secret}}`);
      template.push(`{${secret}}`);
      templated = true;
    } else if (colon) {
      const name = colon[1]!;
      concrete.push(pathValues.get(name) ? encodeURIComponent(pathValues.get(name)!) : `{${name}}`);
      template.push(`{${name}}`);
      templated = true;
    } else if (whole && !LITERAL_VARIABLE.test(whole[1]!)) {
      const name = whole[1]!;
      const value = variables.get(name);
      concrete.push(value ? encodeURIComponent(value) : `{${name}}`);
      template.push(`{${name}}`);
      templated = true;
    } else {
      const value = resolve(segment, variables).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, "{$1}");
      concrete.push(value);
      template.push(value);
    }
  }
  const search = new URLSearchParams();
  for (const item of query) search.append(item.key, resolve(item.value, variables).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, ""));
  const qs = search.toString();
  const href = `${baseUrl.origin}/${concrete.join("/")}${qs ? `?${qs}` : ""}`;
  return { url: href, ...(templated ? { template: `/${template.join("/")}` } : {}), ...(unknownBase ? { unknownBase } : {}) };
}

function authOf(raw: unknown): ObservedAuth | "none" | "unknown" | undefined {
  if (!isRecord(raw) || typeof raw.type !== "string") return undefined;
  const attributes = (name: string): Map<string, string> => {
    const out = new Map<string, string>();
    const list = raw[name];
    if (Array.isArray(list)) for (const item of list) if (isRecord(item) && typeof item.key === "string") out.set(item.key, item.value == null ? "" : String(item.value));
    return out;
  };
  switch (raw.type) {
    case "noauth":
      return "none";
    case "bearer":
    case "oauth2":
    case "jwt":
      return { kind: "http", scheme: "bearer" };
    case "basic":
      return { kind: "http", scheme: "basic" };
    case "apikey": {
      const attrs = attributes("apikey");
      const where = attrs.get("in") === "query" ? "query" : "header";
      return { kind: "apiKey", in: where, name: attrs.get("key") || "X-API-Key" };
    }
    default:
      return "unknown";
  }
}

function headersOf(list: unknown, variables: Variables): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!isRecord(item) || item.disabled === true || typeof item.key !== "string") continue;
    out[item.key.toLowerCase()] = resolve(item.value == null ? "" : String(item.value), variables);
  }
  return out;
}

/**
 * {{var}} inside raw JSON. A scanner tracks whether each placeholder sits inside a
 * string literal: inside, it becomes the variable's text (or its name); outside, the
 * variable's JSON value, or null when it has none. A regex cannot tell the two apart.
 */
function jsonWithPlaceholders(raw: string, variables: Variables): unknown {
  let out = "";
  let inString = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (inString && char === "\\") {
      out += char + (raw[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      out += char;
      continue;
    }
    if (char === "{" && raw[index + 1] === "{") {
      const close = raw.indexOf("}}", index + 2);
      if (close !== -1) {
        const name = raw.slice(index + 2, close).trim();
        const value = variables.get(name);
        if (inString) {
          out += JSON.stringify(value ?? name).slice(1, -1);
        } else if (value === undefined) {
          out += "null";
        } else {
          try {
            JSON.parse(value);
            out += value;
          } catch {
            out += JSON.stringify(value);
          }
        }
        index = close + 1;
        continue;
      }
    }
    out += char;
  }
  return JSON.parse(out);
}

function bodyOf(raw: unknown, headers: Record<string, string>, variables: Variables, notes: Set<string>): ExchangeBody | undefined {
  if (!isRecord(raw) || raw.disabled === true || typeof raw.mode !== "string") return undefined;
  switch (raw.mode) {
    case "raw": {
      const source = typeof raw.raw === "string" ? raw.raw : "";
      if (!source.trim()) return undefined;
      const options = isRecord(raw.options) && isRecord(raw.options.raw) ? raw.options.raw : {};
      const declared = (headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      const looksJson = options.language === "json" || declared.includes("json") || /^\s*[[{]/.test(source);
      if (!looksJson) return { mediaType: declared || "text/plain", text: resolve(source, variables) };
      try {
        return { mediaType: declared && declared.includes("json") ? declared : "application/json", text: JSON.stringify(jsonWithPlaceholders(source, variables)) };
      } catch {
        notes.add("A raw JSON body could not be parsed (it may hold Postman script output); its fields are unknown.");
        return { mediaType: "application/json" };
      }
    }
    case "urlencoded": {
      const fields = (Array.isArray(raw.urlencoded) ? raw.urlencoded : []).filter(isRecord).filter((item) => item.disabled !== true && typeof item.key === "string");
      const params = new URLSearchParams();
      for (const field of fields) params.append(String(field.key), resolve(field.value == null ? "" : String(field.value), variables));
      return { mediaType: "application/x-www-form-urlencoded", text: params.toString(), fields: fields.map((field) => ({ name: String(field.key), value: resolve(field.value == null ? "" : String(field.value), variables) })) };
    }
    case "formdata": {
      const fields = (Array.isArray(raw.formdata) ? raw.formdata : []).filter(isRecord).filter((item) => item.disabled !== true && typeof item.key === "string");
      return {
        mediaType: "multipart/form-data",
        fields: fields.map((field) => (field.type === "file" ? { name: String(field.key), file: true } : { name: String(field.key), value: resolve(field.value == null ? "" : String(field.value), variables) })),
      };
    }
    case "file":
      return { mediaType: (headers["content-type"] ?? "application/octet-stream").split(";")[0]!.trim() };
    case "graphql":
      notes.add("GraphQL request bodies in the collection were read as routes only; use lockstep with the GraphQL SDL for those.");
      return { mediaType: "application/json" };
    default:
      return undefined;
  }
}

export interface PostmanReadResult {
  name: string;
  exchanges: Exchange[];
  /** Requests read (an item with three saved responses is one request). */
  requests: number;
  notes: string[];
}

interface Scope {
  folder: string[];
  variables: Variables;
  auth: ObservedAuth | "none" | "unknown" | undefined;
}

/** Read a Postman v2.1 (or v2.0) collection into redacted exchanges. */
export function readPostman(raw: unknown, sourceId: string, redact: RedactOptions = {}): PostmanReadResult {
  if (!isRecord(raw) || !isRecord(raw.info) || !Array.isArray(raw.item)) {
    throw new PostmanError("not a Postman collection: expected { info, item: [...] }");
  }
  const schema = typeof raw.info.schema === "string" ? raw.info.schema : "";
  if (schema && !/collection\/v2\.[01]\.0/.test(schema)) throw new PostmanError(`unsupported Postman collection schema ${schema}; export as Collection v2.1`);
  const name = typeof raw.info.name === "string" ? raw.info.name : "Postman collection";
  const exchanges: Exchange[] = [];
  const notes = new Set<string>();
  const unknownBases = new Set<string>();
  let requests = 0;

  const visit = (items: unknown[], scope: Scope): void => {
    for (const item of items) {
      if (!isRecord(item)) continue;
      const itemName = typeof item.name === "string" ? item.name : "";
      const variables = readVariables(item.variable, scope.variables);
      if (Array.isArray(item.item)) {
        const folderAuth = authOf(item.auth);
        visit(item.item, { folder: [...scope.folder, itemName], variables, auth: folderAuth ?? scope.auth });
        continue;
      }
      if (item.request === undefined) continue;
      requests += 1;
      const request: Json = typeof item.request === "string" ? { url: item.request, method: "GET" } : isRecord(item.request) ? item.request : {};
      const where = [...scope.folder, itemName || `request ${requests}`].filter(Boolean).join(" / ");
      const auth = authOf(request.auth) ?? scope.auth;
      if (auth === "unknown") notes.add(`${where}: an auth type Postman supports but recovery does not read (digest, hawk, aws, ntlm) was used; the scheme is not in the draft.`);
      const declaredAuth = auth === "unknown" ? undefined : auth;
      const description = text(request.description) ?? text(item.description);
      const method = typeof request.method === "string" ? request.method.toUpperCase() : "GET";
      const responses = Array.isArray(item.response) ? item.response.filter(isRecord) : [];
      const requestRedact: RedactOptions = { ...redact, secrets: [...(redact.secrets ?? []), ...secretValues(variables)] };
      const build = (rawRequest: Json, response?: Json): void => {
        const built = buildUrl(rawRequest.url ?? request.url, variables);
        if (!built) {
          notes.add(`${where}: the request has no URL and was skipped.`);
          return;
        }
        if (built.unknownBase) unknownBases.add(built.unknownBase);
        const headers = headersOf(rawRequest.header ?? request.header, variables);
        const body = bodyOf(rawRequest.body ?? request.body, headers, variables, notes);
        let responseBody: ExchangeBody | undefined;
        let responseHeaders: Record<string, string> = {};
        let status: number | undefined;
        if (response) {
          status = typeof response.code === "number" ? response.code : Number.parseInt(String(response.status ?? ""), 10) || undefined;
          responseHeaders = headersOf(response.header, variables);
          const media = (responseHeaders["content-type"] ?? (response._postman_previewlanguage === "json" ? "application/json" : "")).split(";")[0]!.trim().toLowerCase();
          if (typeof response.body === "string" && response.body.trim()) {
            const looksJson = media.includes("json") || /^\s*[[{]/.test(response.body);
            responseBody = { mediaType: looksJson && !media ? "application/json" : media || "text/plain", text: response.body };
          }
        }
        exchanges.push({
          source: sourceId,
          method: typeof rawRequest.method === "string" ? rawRequest.method.toUpperCase() : method,
          url: redactUrl(built.url, requestRedact),
          ...(built.template ? { pathTemplate: built.template } : {}),
          requestHeaders: redactHeaders(headers, requestRedact),
          ...(body ? { requestBody: redactBody(body, requestRedact) } : {}),
          ...(status !== undefined ? { status } : {}),
          responseHeaders: redactHeaders(responseHeaders, requestRedact),
          ...(responseBody ? { responseBody: redactBody(responseBody, requestRedact) } : {}),
          where: response && typeof response.name === "string" ? `${where} (example: ${response.name})` : where,
          ...(itemName ? { name: itemName } : {}),
          ...(description ? { description } : {}),
          ...(declaredAuth ? { declaredAuth } : {}),
        });
      };
      // The request as saved is evidence of its own (all its query parameters, its body),
      // even when the saved examples were sent with fewer.
      build(request);
      for (const response of responses) build(isRecord(response.originalRequest) ? response.originalRequest : request, response);
    }
  };
  visit(raw.item, { folder: [], variables: readVariables(raw.variable, new Map()), auth: authOf(raw.auth) });
  if (unknownBases.size) notes.add(`The base URL ${[...unknownBases].join(", ")} has no value in the collection, so the draft uses ${UNKNOWN_ORIGIN}. Pass --base-url or export the environment.`);
  return { name, exchanges, requests, notes: [...notes] };
}
