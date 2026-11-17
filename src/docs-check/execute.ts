import type { ApiIR, Operation } from "../ir.js";
import { REFERENCE_TOKEN } from "../serve.js";
import type { CallIssue } from "./check-http.js";
import type { HttpCall } from "./shell.js";
import type { ExecutionResult } from "./types.js";

export interface ExecuteTarget {
  kind: "reference" | "live";
  baseUrl: string;
  /** Reference: the reference token. Live: LOCKSTEP_TOKEN, if set. Never printed. */
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Methods a live run may send. Anything that writes is refused, whatever the docs show. */
export const LIVE_SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hasRuntimeValue(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === "<expr>") return true;
  if (Array.isArray(value)) return value.some((item) => hasRuntimeValue(item, depth + 1));
  if (value && typeof value === "object") return Object.values(value).some((item) => hasRuntimeValue(item, depth + 1));
  return false;
}

function authHeaders(ir: ApiIR, token: string, url: URL): Record<string, string> {
  const headers: Record<string, string> = {};
  const schemes = [ir.authScheme ?? { kind: ir.auth }, ...Object.values(ir.authSchemes ?? {})];
  for (const scheme of schemes) {
    if (scheme.kind === "bearer") headers.authorization = `Bearer ${token}`;
    if (scheme.kind === "basic") headers.authorization = `Basic ${Buffer.from(token.includes(":") ? token : `${token}:`).toString("base64")}`;
    if (scheme.kind === "apiKey" && scheme.name) {
      if (scheme.in === "query") url.searchParams.set(scheme.name, token);
      else if (scheme.in === "cookie") headers.cookie = `${scheme.name}=${token}`;
      else headers[scheme.name.toLowerCase()] = token;
    }
  }
  return headers;
}

function authHeaderNames(ir: ApiIR): Set<string> {
  const out = new Set(["authorization", "cookie"]);
  for (const scheme of [ir.authScheme, ...Object.values(ir.authSchemes ?? {})]) if (scheme?.kind === "apiKey" && scheme.name) out.add(scheme.name.toLowerCase());
  return out;
}

/** Headers any request may carry. Everything else must be a header parameter the operation declares. */
const PLAIN_HEADERS = new Set(["accept", "content-type", "accept-language"]);

/** A query key that looks like a credential: `api_key`, `access_token`, `signature`. */
const CREDENTIAL_NAME = /key|token|secret|signature|password|passwd|session|auth|credential/i;

/**
 * The example's headers that may leave the machine: accept and content-type, and
 * header parameters the operation declares. Credentials, declared or not
 * (`Authorization`, `Cookie`, an undeclared `X-Api-Key`), never do.
 */
function forwardedHeaders(ir: ApiIR, op: Operation, call: HttpCall): Record<string, string> {
  const auth = authHeaderNames(ir);
  const declared = new Set(op.headerParams.map((param) => param.name.toLowerCase()));
  const out: Record<string, string> = {};
  for (const [key, value] of call.headers) {
    const name = key.toLowerCase();
    if (auth.has(name)) continue;
    if (PLAIN_HEADERS.has(name) || declared.has(name)) out[name] = value;
  }
  return out;
}

/** Query keys that look like credentials are dropped unless the operation declares them as query parameters. */
function forwardedQuery(ir: ApiIR, op: Operation, query: [string, string][]): [string, string][] {
  const declared = new Set(op.queryParams.map((param) => param.name));
  const authQuery = new Set([ir.authScheme, ...Object.values(ir.authSchemes ?? {})].filter((scheme) => scheme?.kind === "apiKey" && scheme.in === "query").map((scheme) => scheme!.name!));
  return query.filter(([key]) => !authQuery.has(key) && (declared.has(key) || !CREDENTIAL_NAME.test(key)));
}

/**
 * Send one documented request to the reference server (or, for safe methods
 * only, to a live base URL) and say whether the server accepts it. Example
 * credentials are always dropped: only accept, content-type and the operation's
 * declared header parameters are forwarded, and credential-looking query keys
 * the operation does not declare are removed. The only credential sent is the
 * target's.
 */
export async function executeCall(
  target: ExecuteTarget,
  ir: ApiIR,
  call: HttpCall,
  op: Operation,
  specPath: string,
): Promise<{ result: ExecutionResult; issue?: CallIssue }> {
  const method = call.method === "HEAD" ? "HEAD" : op.method.toUpperCase();
  const base = target.baseUrl.replace(/\/+$/, "");
  const path = specPath.replace(/\{[^}]+\}|:[A-Za-z_]\w*|<[^>]+>/g, "example");
  const url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [key, value] of forwardedQuery(ir, op, call.query)) url.searchParams.append(key, value);
  const record = (status: number | undefined, note: string): ExecutionResult => ({ target: target.kind, method, url: `${url.origin}${url.pathname}`, status, note });
  if (target.kind === "live" && !LIVE_SAFE_METHODS.has(method)) return { result: record(undefined, `not sent: ${method} is not a safe method and the target is live`) };
  if (call.body?.kind === "json" && hasRuntimeValue(call.body.value)) return { result: record(undefined, "not sent: the body holds values computed at runtime") };
  if (call.body?.kind === "unparsed") return { result: record(undefined, `not sent: ${call.body.reason}`) };
  const headers = forwardedHeaders(ir, op, call);
  if (target.token) Object.assign(headers, authHeaders(ir, target.token, url));
  let body: string | undefined;
  if (call.body?.kind === "json") {
    body = JSON.stringify(call.body.value);
    headers["content-type"] ??= "application/json";
  } else if (call.body?.kind === "form") {
    body = new URLSearchParams(call.body.fields).toString();
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), target.timeoutMs ?? 10_000);
  try {
    const response = await (target.fetchImpl ?? fetch)(url, { method, headers, body: method === "GET" || method === "HEAD" ? undefined : body, signal: controller.signal, redirect: "manual" });
    const text = method === "HEAD" ? "" : await response.text();
    const status = response.status;
    const excerpt = text.replace(/\s+/g, " ").slice(0, 200);
    if (status >= 200 && status < 300) return { result: record(status, "accepted") };
    if (status >= 300 && status < 400) {
      // Not followed: a redirect is the target's routing (a login page, a moved host), not evidence the example is wrong.
      const location = response.headers.get("location");
      let host: string | undefined;
      try {
        host = location ? new URL(location, url).host : undefined;
      } catch {
        host = undefined;
      }
      return { result: record(status, host ? `redirected to ${host}; not counted as drift` : "redirected; not counted as drift") };
    }
    if (status === 401 || status === 403) return { result: record(status, target.kind === "live" ? "auth rejected (set LOCKSTEP_TOKEN); not counted as drift" : "reference auth rejected; not counted as drift") };
    if (status === 404) {
      if (target.kind === "reference" && /"no_route"/.test(text)) {
        return { result: record(status, "no route"), issue: { kind: "execution-rejected", severity: "error", message: `the reference server has no route for ${method} ${specPath}`, line: call.line, offset: call.spans.url?.start, found: String(status) } };
      }
      return { result: record(status, "the example's id does not exist on the target; route accepted") };
    }
    if (status === 429 || status >= 500) return { result: record(status, `target answered ${status}; not counted as drift`) };
    return {
      result: record(status, `rejected: ${excerpt}`),
      issue: { kind: "execution-rejected", severity: "error", message: `${target.kind === "live" ? "the live API" : "the reference server"} rejected ${method} ${specPath} with ${status}: ${excerpt}`, line: call.line, offset: call.spans.url?.start, found: String(status) },
    };
  } catch (error) {
    return { result: record(undefined, `not answered: ${error instanceof Error ? error.message : String(error)}`) };
  } finally {
    clearTimeout(timer);
  }
}

export const REFERENCE_EXECUTION_TOKEN = REFERENCE_TOKEN;
