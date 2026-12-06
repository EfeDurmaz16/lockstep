// Python http.client: conn = http.client.HTTPSConnection("host"), conn.request("POST", "/path?query", payload, headers).
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const PYTHON_HTTP_CLIENT: HttpReaderTemplate = {
  id: "python-http-client",
  language: "python",
  require: [String.raw`http\.client`, String.raw`conn\.request\(`],
  method: { re: String.raw`conn\.request\("([A-Za-z]+)"` },
  url: { re: String.raw`HTTPS?Connection\(${DQ}\)[\s\S]*?conn\.request\("[A-Za-z]+", ${DQ}` },
  headers: { scope: String.raw`^headers = \{\n([\s\S]*?)\n\}`, re: String.raw`${DQ}: ${DQ}`, nameGroup: 1, valueGroup: 2 },
  body: { re: String.raw`^payload = ${DQ}`, encoding: "json", unescape: "c" },
};
