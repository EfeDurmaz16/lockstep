// Python requests: url = "...", querystring = {...}, payload = {...}, headers = {...}, requests.post(url, json=payload, ...).
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const PYTHON_REQUESTS: HttpReaderTemplate = {
  id: "python-requests",
  language: "python",
  require: [String.raw`^import requests`],
  method: { re: String.raw`requests\.(get|post|put|patch|delete|head|options)\(|requests\.request\("([A-Za-z]+)"` },
  url: { re: String.raw`^url = ${DQ}` },
  query: { scope: String.raw`^querystring = \{([^\n]*)\}`, re: String.raw`${DQ}: ${DQ}`, nameGroup: 1, valueGroup: 2 },
  headers: { scope: String.raw`^headers = \{\n([\s\S]*?)\n\}`, re: String.raw`${DQ}: ${DQ}`, nameGroup: 1, valueGroup: 2 },
  body: { re: String.raw`^payload = ([\s\S]*?)\n(?:headers = |\nresponse = )`, encoding: "json", unescape: "python-literal" },
};
