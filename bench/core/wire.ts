// Small readers over recorded exchanges, shared by criteria and facts.
import { bodyText, header, type Exchange } from "../../src/wirekit/index.js";

/** The request carries this text in a header value, the query or the body. */
export function wireCarries(exchange: Exchange, text: string): boolean {
  const request = exchange.request;
  if (request.headers.some(([, value]) => value.includes(text))) return true;
  if (decodeURIComponent(request.query).includes(text)) return true;
  return request.bodyBytes > 0 && bodyText(request).includes(text);
}

export function requestHeader(exchange: Exchange, name: string): string | undefined {
  return header(exchange.request, name);
}

/** "GET /v1/orders?limit=2", for evidence lines. */
export function describeRequest(exchange: Exchange): string {
  const request = exchange.request;
  return `${request.method} ${request.path}${request.query ? `?${request.query}` : ""}`;
}

export function queryParams(exchange: Exchange): URLSearchParams {
  return new URLSearchParams(exchange.request.query);
}
