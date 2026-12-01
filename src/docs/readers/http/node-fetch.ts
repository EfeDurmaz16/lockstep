// JavaScript fetch: fetch('url', { method: 'POST', headers: {...}, body: JSON.stringify({...}) }).
import { JS_KEY, SQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const NODE_FETCH: HttpReaderTemplate = {
  id: "node-fetch",
  language: "js",
  require: [String.raw`\bfetch\('`],
  method: { re: String.raw`^\s+method: '([A-Za-z]+)'`, default: "GET" },
  url: { re: String.raw`\bfetch\(${SQ}` },
  headers: {
    scope: String.raw`^\s+headers: \{\n([\s\S]*?)\n\s+\}`,
    re: String.raw`^\s*${JS_KEY}: ${SQ}`,
    nameGroup: 1,
    valueGroup: 3,
  },
  body: {
    re: String.raw`^\s+body: (?:JSON\.stringify\(([\s\S]*?)\)|new URLSearchParams\(([\s\S]*?)\)|('(?:[^'\\]|\\.)*'))\n\}\)`,
    encoding: "json",
    unescape: "js-literal",
  },
};
