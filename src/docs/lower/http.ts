// A raw HTTP block (request line, headers, blank line, body). parseHttpBlock is moved from
// src/docs-check/shell.ts (lines 464-501); docs-check keeps its own copy until stage F2. lowerHttp turns
// the request into the model's WireCall.
import { findHoles, holeTable, type HoleTable } from "../holes.js";
import type { WireCall } from "../types.js";
import { header, parseBodyText, splitUrl, wireCallOf, type HttpCall } from "./curl.js";

/** A raw HTTP block: request line, headers, blank line, body. */
export function parseHttpBlock(code: string): HttpCall[] {
  const lines = code.split("\n");
  let first = 0;
  while (first < lines.length && !lines[first]!.trim()) first += 1;
  const request = /^\s*([A-Z]+)\s+(\S+)(\s+HTTP\/[\d.]+)?\s*$/.exec(lines[first] ?? "");
  if (!request) return [];
  const headers: [string, string][] = [];
  let k = first + 1;
  for (; k < lines.length && lines[k]!.trim(); k += 1) {
    const colon = lines[k]!.indexOf(":");
    if (colon > 0) headers.push([lines[k]!.slice(0, colon).trim(), lines[k]!.slice(colon + 1).trim()]);
  }
  const bodyText = lines.slice(k + 1).join("\n");
  const offsetOfLine = (line: number) => lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0);
  const lineStart = offsetOfLine(first);
  const methodStart = lineStart + lines[first]!.indexOf(request[1]!);
  const urlStart = lineStart + lines[first]!.indexOf(request[2]!, request[1]!.length);
  let target = request[2]!;
  const hostHeader = header(headers, "host");
  if (target.startsWith("/") && hostHeader) target = `https://${hostHeader}${target}`;
  const parts = splitUrl(target);
  const bodyStart = offsetOfLine(k + 1);
  return [{
    via: "http",
    method: request[1]!,
    methodExplicit: true,
    url: target,
    ...parts,
    headers,
    body: bodyText.trim() ? parseBodyText(bodyText, header(headers, "content-type")) : undefined,
    line: first,
    spans: {
      method: { start: methodStart, end: methodStart + request[1]!.length },
      url: { start: urlStart, end: urlStart + request[2]!.length },
      body: bodyText.trim() ? { start: bodyStart, end: code.length } : undefined,
    },
  }];
}

/** The request of a raw HTTP block as a WireCall. Holes index into `holes`, findHoles(code, "http") when not given. */
export function lowerHttp(code: string, holes?: HoleTable): WireCall[] {
  const table = holes ?? holeTable(code, findHoles(code, "http"));
  return parseHttpBlock(code).map((call) => wireCallOf(call, table, "http", { start: call.spans.method?.start ?? 0, end: code.length }));
}
