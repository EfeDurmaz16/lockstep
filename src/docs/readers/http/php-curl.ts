// PHP curl: curl_setopt_array($curl, [CURLOPT_URL => "...", CURLOPT_CUSTOMREQUEST => "POST", CURLOPT_POSTFIELDS => "...", CURLOPT_HTTPHEADER => [...]]).
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const PHP_CURL: HttpReaderTemplate = {
  id: "php-curl",
  language: "php",
  require: [String.raw`curl_init\(`, String.raw`CURLOPT_URL`],
  method: { re: String.raw`CURLOPT_CUSTOMREQUEST => "([A-Z]+)"`, default: "GET" },
  url: { re: String.raw`CURLOPT_URL => ${DQ}` },
  headers: {
    scope: String.raw`CURLOPT_HTTPHEADER => \[([\s\S]*?)\n\s*\]`,
    re: String.raw`"([^":\\]+): ((?:[^"\\]|\\.)*)"`,
    nameGroup: 1,
    valueGroup: 2,
    unescape: "php",
  },
  body: { re: String.raw`CURLOPT_POSTFIELDS => ${DQ}`, encoding: "json", unescape: "php" },
};
