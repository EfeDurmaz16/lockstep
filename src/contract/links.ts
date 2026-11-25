/**
 * OpenAPI runtime expressions (3.x, "Runtime Expressions"), read against one recorded exchange:
 * "$response.body#/id", "$response.header.Location", "$request.path.id", "$request.query.x",
 * "$request.header.x", "$request.body#/a", "$method", "$statusCode", "$url". Text that does not
 * start with "$" is a constant, and "{$...}" inside text is replaced by the value it names.
 */
import type { JsonValue } from "../source/json.js";
import { pointerGet } from "../source/pointers.js";
import { bodyJson, bodyText, header, type Exchange, type WireRequest, type WireResponse } from "../wirekit/exchange.js";
import type { ExpressionValue } from "./types.js";

const fail = (reason: string): ExpressionValue => ({ ok: false, reason });

function decodeQueryPart(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

function queryValue(query: string, name: string): string | undefined {
  for (const pair of query.split("&")) {
    if (pair === "") continue;
    const cut = pair.indexOf("=");
    const key = decodeQueryPart(cut < 0 ? pair : pair.slice(0, cut));
    if (key === name) return cut < 0 ? "" : decodeQueryPart(pair.slice(cut + 1));
  }
  return undefined;
}

function bodyValue(message: WireRequest | WireResponse, fragment: string | undefined, side: string): ExpressionValue {
  const parsed = bodyJson(message);
  if (!parsed.ok) {
    if (fragment === undefined && bodyText(message) !== "") return { ok: true, value: bodyText(message) };
    return fail(`the ${side} body is not JSON`);
  }
  const value = fragment === undefined || fragment === "" ? parsed.value : pointerGet(parsed.value, `#${fragment}`);
  if (value === undefined) return fail(`the ${side} body has nothing at ${fragment ?? "the root"}`);
  return { ok: true, value: value as JsonValue };
}

function source(rest: string, message: WireRequest | WireResponse, side: "request" | "response", exchange: Exchange, pathValues: Readonly<Record<string, string>>): ExpressionValue {
  if (rest === "body" || rest.startsWith("body#")) return bodyValue(message, rest === "body" ? undefined : rest.slice("body#".length), side);
  if (rest.startsWith("header.")) {
    const name = rest.slice("header.".length);
    const value = header(message, name);
    return value === undefined ? fail(`the ${side} has no ${name} header`) : { ok: true, value };
  }
  if (side === "request" && rest.startsWith("query.")) {
    const name = rest.slice("query.".length);
    const value = queryValue(exchange.request.query, name);
    return value === undefined ? fail(`the request has no query parameter ${name}`) : { ok: true, value };
  }
  if (side === "request" && rest.startsWith("path.")) {
    const name = rest.slice("path.".length);
    const value = pathValues[name];
    return value === undefined ? fail(`the request path has no parameter ${name}`) : { ok: true, value };
  }
  return fail(`"$${side}.${rest}" is not a runtime expression`);
}

function evalOne(expression: string, exchange: Exchange, pathValues: Readonly<Record<string, string>>): ExpressionValue {
  if (expression === "$method") return { ok: true, value: exchange.request.method };
  if (expression === "$url") return { ok: true, value: exchange.request.query ? `${exchange.request.path}?${exchange.request.query}` : exchange.request.path };
  if (expression === "$statusCode") return exchange.response ? { ok: true, value: exchange.response.status } : fail("the exchange has no response");
  if (expression.startsWith("$request.")) return source(expression.slice("$request.".length), exchange.request, "request", exchange, pathValues);
  if (expression.startsWith("$response.")) {
    if (!exchange.response) return fail("the exchange has no response");
    return source(expression.slice("$response.".length), exchange.response, "response", exchange, pathValues);
  }
  return fail(`"${expression}" is not a runtime expression`);
}

/** "$response.body#/id", "$response.header.Location", "$request.path.id", "$request.query.x", "$request.body#/a". */
export function evalRuntimeExpression(expression: string, exchange: Exchange, pathValues: Readonly<Record<string, string>>): ExpressionValue {
  if (expression.startsWith("$")) return evalOne(expression, exchange, pathValues);
  if (!expression.includes("{$")) return { ok: true, value: expression };
  let failed: ExpressionValue | undefined;
  const text = expression.replace(/\{(\$[^}]+)\}/g, (whole, inner: string) => {
    const found = evalOne(inner, exchange, pathValues);
    if (!found.ok) {
      failed ??= found;
      return whole;
    }
    return typeof found.value === "string" ? found.value : JSON.stringify(found.value);
  });
  return failed ?? { ok: true, value: text };
}
