// JavaScript axios: const options = { method, url, params: {...}, headers: {...}, data: {...} }; axios.request(options).
import { JS_KEY, SQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const NODE_AXIOS: HttpReaderTemplate = {
  id: "node-axios",
  language: "js",
  require: [String.raw`\baxios\b`],
  method: { re: String.raw`^\s+method: '([A-Za-z]+)'`, default: "GET" },
  url: { re: String.raw`^\s+url: ${SQ}` },
  query: { scope: String.raw`^\s+params: \{([^\n]*)\},?$`, re: String.raw`${JS_KEY}: ${SQ}`, nameGroup: 1, valueGroup: 3 },
  headers: { scope: String.raw`^\s+headers: \{([^\n]*)\},?$`, re: String.raw`${JS_KEY}: ${SQ}`, nameGroup: 1, valueGroup: 3 },
  body: {
    re: String.raw`^\s+data: (?:new URLSearchParams\(([\s\S]*?)\)|([\s\S]*?))\n\};`,
    encoding: "json",
    unescape: "js-literal",
  },
};
