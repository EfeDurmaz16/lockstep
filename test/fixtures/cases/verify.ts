/**
 * The property the cases tests hold a generated call to, written apart from the generator's own
 * check: the request is built from `expectedRequest` (the raw-spec serializer), routed through the
 * contract's route table, and every parameter and the body are read back with the contract's
 * decoders and judged by the contract's validators. [] is a pass.
 */
import { decodeBody, decodeParam, encodeBody, queryText } from "../../../src/contract/params.js";
import type { Contract, ContractOperation } from "../../../src/contract/types.js";
import { expectedRequest } from "../../../src/cases/serialize.js";
import type { CaseInput } from "../../../src/cases/types.js";
import type { WireRequest } from "../../../src/wirekit/exchange.js";

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object" && !Array.isArray(b)) {
    const left = Object.keys(a as object);
    const right = Object.keys(b as object);
    return left.length === right.length && left.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
  }
  return false;
}

export function requestOf(contract: Contract, operation: ContractOperation, input: CaseInput): WireRequest {
  const expected = expectedRequest(operation, input, contract.basePaths[0] ?? "");
  const headers: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(input.headers)) headers.push([name.toLowerCase(), value]);
  let bodyBase64 = "";
  let bodyBytes = 0;
  if (input.body !== undefined) {
    const media = operation.body?.media.find((entry) => entry.mediaType === expected.body?.mediaType);
    if (!media) throw new Error(`${operation.key}: the expected request names no declared media type for the body`);
    const encoded = encodeBody(media, input.body);
    headers.push(["content-type", encoded.contentType]);
    bodyBase64 = Buffer.from(encoded.bytes).toString("base64");
    bodyBytes = encoded.bytes.length;
  }
  return { method: expected.method, path: expected.path, query: queryText(expected.query), headers, bodyBase64, bodyBytes, httpVersion: "1.1" };
}

/** Every way the call breaks the request side of the contract. */
export function violations(contract: Contract, operation: ContractOperation, input: CaseInput): string[] {
  const out: string[] = [];
  const request = requestOf(contract, operation, input);
  const route = contract.route(request.method, request.path);
  // Two templates of one shape ("/apps/{id}/x" and "/apps/{app_id}/x", which Whop declares) route to the first; the holes are then matched by position.
  const holes = (template: string): string[] => [...template.matchAll(/\{([^}]+)\}/g)].map((found) => found[1]!);
  const shape = (template: string): string => template.replace(/\{[^}]+\}/g, "{}");
  if (route.kind !== "match" || shape(route.template) !== shape(operation.node.route.path)) {
    out.push(`${request.method} ${request.path} does not route to ${operation.node.route.path}`);
    return out;
  }
  const theirs = holes(route.template);
  const pathValues = Object.fromEntries(holes(operation.node.route.path).map((name, index) => [name, route.params[theirs[index]!]!]));
  const given = { path: input.path, query: input.query, header: input.headers, cookie: input.cookies } as const;
  for (const param of operation.params) {
    const { decl } = param;
    const value = (given[decl.in] as Record<string, unknown>)[decl.wire];
    if (value === undefined) {
      if (decl.required) out.push(`required ${decl.in} parameter ${decl.wire} is absent`);
      continue;
    }
    const decoded = decodeParam(param, request, pathValues);
    if (!decoded.ok) out.push(`${decl.in} ${decl.wire} does not decode: ${decoded.detail}`);
    else if (!decoded.present) out.push(`${decl.in} ${decl.wire} is not on the wire`);
    else {
      if (decl.in !== "header" && !same(decoded.value, value)) out.push(`${decl.in} ${decl.wire} decodes to ${JSON.stringify(decoded.value)}, sent ${JSON.stringify(value)}`);
      const issues = param.schema.validate(decoded.value, "request");
      if (issues.length > 0) out.push(`${decl.in} ${decl.wire}: ${issues[0]!.keyword} ${issues[0]!.message}`);
    }
  }
  if (input.body === undefined) {
    if (operation.body?.required && operation.body.media.length > 0) out.push("the required body is absent");
    return out;
  }
  const body = decodeBody(operation.body?.media ?? [], request);
  if (!body.ok) out.push(`the body does not decode: ${body.detail}`);
  else if (body.media.schema) {
    const sent = body.media.kind === "json" ? input.body : body.value;
    const issues = body.media.schema.validate(sent, "request");
    if (issues.length > 0) out.push(`body ${issues[0]!.instancePath}: ${issues[0]!.keyword} ${issues[0]!.message}`);
    if (body.media.kind === "json" && !same(body.value, input.body)) out.push("the JSON body does not read back equal");
  }
  return out;
}
