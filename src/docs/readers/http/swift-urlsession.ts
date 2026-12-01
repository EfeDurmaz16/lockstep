// Swift URLSession, as httpsnippet writes it (Fern and ReadMe pages): let headers = [...], let parameters = [...]
// as [String : Any], NSMutableURLRequest(url: NSURL(string: "url")!), request.httpMethod = "POST". Swift has no
// LanguageId, so this template is tried only on swift fences (OUT_OF_SCOPE_READERS) and its findings stay static.
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const SWIFT_URLSESSION: HttpReaderTemplate = {
  id: "swift-urlsession",
  language: "other",
  require: [String.raw`URLSession`, String.raw`NSURL\(string:|URLRequest\(url:`],
  method: { re: String.raw`request\.httpMethod = "([A-Z]+)"`, default: "GET" },
  url: { re: String.raw`(?:NSURL|URL)\(string: ${DQ}\)` },
  headers: { scope: String.raw`let headers = \[([\s\S]*?)\n\]`, re: String.raw`${DQ}: ${DQ}`, nameGroup: 1, valueGroup: 2 },
  // One line (["domain": "example.com"] as [String : Any]) or several, closed by a "]" at the start of a line.
  body: { re: String.raw`let parameters = (\[[^\n]*?\]|\[[\s\S]*?\n\])(?: as \[String ?: ?Any\])?[ \t]*\n`, group: 1, encoding: "json", unescape: "swift-literal" },
};
