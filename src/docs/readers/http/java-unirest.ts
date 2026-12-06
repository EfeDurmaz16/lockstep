// Java Unirest: Unirest.post("url").header("Name", "value").body("...").asString().
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const JAVA_UNIREST: HttpReaderTemplate = {
  id: "java-unirest",
  language: "java",
  require: [String.raw`Unirest\.[a-z]+\(`],
  method: { re: String.raw`Unirest\.(get|post|put|patch|delete|head|options)\(` },
  url: { re: String.raw`Unirest\.[a-z]+\(${DQ}\)` },
  headers: { re: String.raw`\.header\(${DQ}, ${DQ}\)`, nameGroup: 1, valueGroup: 2 },
  body: { re: String.raw`\.body\(${DQ}\)`, encoding: "json", unescape: "c" },
};
