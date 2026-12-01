// Java OkHttp: new Request.Builder().url("url").post(body).addHeader("Name", "value"), RequestBody.create(mediaType, "...").
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const JAVA_OKHTTP: HttpReaderTemplate = {
  id: "java-okhttp",
  language: "java",
  require: [String.raw`OkHttpClient`, String.raw`Request\.Builder\(\)`],
  method: { re: String.raw`^\s*\.(get|post|put|patch|delete|head)\(|\.method\("([A-Z]+)"`, default: "GET" },
  url: { re: String.raw`\.url\(${DQ}\)` },
  headers: { re: String.raw`\.(?:addHeader|header)\(${DQ}, ${DQ}\)`, nameGroup: 1, valueGroup: 2 },
  body: { re: String.raw`RequestBody\.create\((?:mediaType, ${DQ}|${DQ}, mediaType)\)`, encoding: "json", unescape: "c" },
};
