// Java java.net.http: HttpRequest.newBuilder().uri(URI.create("url")).header(...).method("POST", BodyPublishers.ofString("...")).
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const JAVA_NET_HTTP: HttpReaderTemplate = {
  id: "java-net-http",
  language: "java",
  require: [String.raw`HttpRequest\.newBuilder\(\)`],
  method: { re: String.raw`\.method\("([A-Z]+)"|^\s*\.(GET|DELETE)\(\)|^\s*\.(POST|PUT)\(`, default: "GET" },
  url: { re: String.raw`URI\.create\(${DQ}\)` },
  headers: { re: String.raw`\.header\(${DQ}, ${DQ}\)`, nameGroup: 1, valueGroup: 2 },
  body: { re: String.raw`BodyPublishers\.ofString\(${DQ}\)`, encoding: "json", unescape: "c" },
};
