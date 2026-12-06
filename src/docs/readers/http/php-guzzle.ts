// PHP Guzzle: $client->request('POST', 'url', ['body' => '...', 'headers' => ['Name' => 'value']]).
import { SQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const PHP_GUZZLE: HttpReaderTemplate = {
  id: "php-guzzle",
  language: "php",
  require: [String.raw`GuzzleHttp`],
  method: { re: String.raw`->request\('([A-Z]+)'` },
  url: { re: String.raw`->request\('[A-Z]+', ${SQ}` },
  headers: {
    scope: String.raw`'headers' => \[([\s\S]*?)\n\s*\]`,
    re: String.raw`${SQ} => ${SQ}`,
    nameGroup: 1,
    valueGroup: 2,
    unescape: "php-single",
  },
  body: { re: String.raw`'body' => ${SQ}`, encoding: "json", unescape: "php-single" },
  // 'multipart' => [['name' => 'model', 'contents' => '...'], ['name' => 'file', 'filename' => 'a.wav', 'contents' => null]]
  multipart: { re: String.raw`'name' => ${SQ},\s*(?:'filename' => '(?:[^'\\]|\\.)*',\s*)?'contents' => (?:${SQ}|null)`, nameGroup: 1, valueGroup: 2, unescape: "php-single" },
};
