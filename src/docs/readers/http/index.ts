// The raw-HTTP readers (design PR 9 section 3.6): one template per client idiom seen on the measured docs
// pages, tried in order. A snippet no template reads is NotLowered, never a guessed request.
import type { LanguageId } from "../../../lang.js";
import type { NotLowered, WireCall } from "../../types.js";
import { CSHARP_HTTPCLIENT } from "./csharp-httpclient.js";
import { CSHARP_RESTSHARP } from "./csharp-restsharp.js";
import { runHttpReader } from "./engine.js";
import { GO_NET_HTTP } from "./go-net-http.js";
import { JAVA_NET_HTTP } from "./java-net-http.js";
import { JAVA_OKHTTP } from "./java-okhttp.js";
import { JAVA_UNIREST } from "./java-unirest.js";
import { NODE_AXIOS } from "./node-axios.js";
import { NODE_FETCH } from "./node-fetch.js";
import { PHP_CURL } from "./php-curl.js";
import { PHP_GUZZLE } from "./php-guzzle.js";
import { PYTHON_HTTP_CLIENT } from "./python-http-client.js";
import { PYTHON_HTTPX } from "./python-httpx.js";
import { PYTHON_REQUESTS } from "./python-requests.js";
import { RUBY_NET_HTTP } from "./ruby-net-http.js";
import { SHELL_HTTPIE } from "./shell-httpie.js";
import { SWIFT_URLSESSION } from "./swift-urlsession.js";
import type { HttpReaderTemplate } from "./types.js";

export { runHttpReader } from "./engine.js";
export { docValueFromJson } from "../../types.js";
export type { HttpPairPattern, HttpReaderTemplate, HttpUnescape } from "./types.js";

/** Every template. The order only matters when two templates' require patterns both match one snippet; none do on the calibration set. */
export const HTTP_READERS: readonly HttpReaderTemplate[] = [
  GO_NET_HTTP,
  RUBY_NET_HTTP,
  JAVA_UNIREST,
  JAVA_OKHTTP,
  JAVA_NET_HTTP,
  PHP_CURL,
  PHP_GUZZLE,
  CSHARP_HTTPCLIENT,
  CSHARP_RESTSHARP,
  NODE_FETCH,
  NODE_AXIOS,
  PYTHON_REQUESTS,
  PYTHON_HTTPX,
  PYTHON_HTTP_CLIENT,
  SHELL_HTTPIE,
];

/**
 * Templates for fences whose language has no LanguageId, by fence language. Such a block is read only by these;
 * without one it stays language-out-of-scope and gets the lexical key scan.
 */
export const OUT_OF_SCOPE_READERS: Readonly<Record<string, readonly HttpReaderTemplate[]>> = { swift: [SWIFT_URLSESSION] };

/**
 * The request an out-of-scope fence sends, when a template for its fence language reads it; "parse-failed" when
 * the idiom is there but its URL or body cannot be read (httpsnippet's Swift writes `"value": ` with no value for a
 * field it has no example for); undefined when no template's idiom is in the code.
 */
export function readOutOfScopeSnippet(code: string, lang: string): WireCall | NotLowered | undefined {
  const tried: string[] = [];
  for (const template of OUT_OF_SCOPE_READERS[lang.toLowerCase()] ?? []) {
    const call = runHttpReader(template, code);
    if (call) return call;
    if (requireMatches(template, code)) tried.push(template.id);
  }
  return tried.length ? { kind: "none", reason: "parse-failed", detail: `the ${tried.join(", ")} idiom is present but its URL or body is not a literal` } : undefined;
}

/** A JavaScript template also reads TypeScript; a template for "other" (a shell client) reads any fence. */
function applies(template: HttpReaderTemplate, language: LanguageId | undefined): boolean {
  if (language === undefined || template.language === "other") return true;
  return template.language === language || (template.language === "js" && language === "ts");
}

function requireMatches(template: HttpReaderTemplate, code: string): boolean {
  return template.require.every((source) => {
    try {
      return new RegExp(source, "m").test(code);
    } catch {
      return false;
    }
  });
}

/**
 * The request a raw-HTTP snippet sends. "no-reader-matched" when no template's idiom is in the code;
 * "parse-failed" when an idiom is there but its URL or body could not be read (a variable, a call).
 */
export function readHttpSnippet(code: string, language: LanguageId | undefined): WireCall | NotLowered {
  const candidates = HTTP_READERS.filter((template) => applies(template, language));
  const tried: string[] = [];
  for (const template of candidates) {
    const call = runHttpReader(template, code);
    if (call) return call;
    if (requireMatches(template, code)) tried.push(template.id);
  }
  if (tried.length > 0) return { kind: "none", reason: "parse-failed", detail: `the ${tried.join(", ")} idiom is present but its URL or body is not a literal` };
  return { kind: "none", reason: "no-reader-matched", detail: `no raw-HTTP template reads this ${language ?? "untyped"} snippet` };
}
