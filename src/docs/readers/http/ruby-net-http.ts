// Ruby Net::HTTP: Net::HTTP::Post.new(url), request["Name"] = 'value', request.body = "...".
import { DQ, SQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const RUBY_NET_HTTP: HttpReaderTemplate = {
  id: "ruby-net-http",
  language: "ruby",
  require: [String.raw`Net::HTTP`],
  method: { re: String.raw`Net::HTTP::(Get|Post|Put|Patch|Delete|Head|Options)\.new` },
  url: { re: String.raw`URI\(${DQ}\)` },
  headers: { re: String.raw`request\[${DQ}\] = ${SQ}`, nameGroup: 1, valueGroup: 2, unescape: "php-single" },
  body: { re: String.raw`request\.body = ${DQ}`, encoding: "json", unescape: "ruby" },
};
