// Python httpx: httpx.request("POST", "url", params={...}, headers={...}, json={...}).
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const PYTHON_HTTPX: HttpReaderTemplate = {
  id: "python-httpx",
  language: "python",
  require: [String.raw`^import httpx`],
  method: { re: String.raw`httpx\.request\(\s*"([A-Za-z]+)"|httpx\.(get|post|put|patch|delete|head|options)\(` },
  url: { re: String.raw`httpx\.(?:request\(\s*"[A-Za-z]+",|[a-z]+\()\s*${DQ}` },
  query: { scope: String.raw`^\s+params=\{([^\n]*)\},$`, re: String.raw`${DQ}: ${DQ}`, nameGroup: 1, valueGroup: 2 },
  headers: { scope: String.raw`^\s+headers=\{([^\n]*)\},$`, re: String.raw`${DQ}: ${DQ}`, nameGroup: 1, valueGroup: 2 },
  body: { re: String.raw`^\s+(?:json|data|content)=([\s\S]*?),\n\)`, encoding: "json", unescape: "python-literal" },
};
