// Go net/http: http.NewRequest("POST", url, strings.NewReader("...")), req.Header.Add.
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const GO_NET_HTTP: HttpReaderTemplate = {
  id: "go-net-http",
  language: "go",
  require: [String.raw`"net/http"`, String.raw`http\.NewRequest(?:WithContext)?\(`],
  method: { re: String.raw`http\.NewRequest(?:WithContext)?\((?:[^,]+, )?"([A-Z]+)"` },
  url: { re: String.raw`url := ${DQ}` },
  headers: { re: String.raw`req\.Header\.(?:Add|Set)\(${DQ}, ${DQ}\)`, nameGroup: 1, valueGroup: 2 },
  body: { re: String.raw`strings\.NewReader\(${DQ}\)`, encoding: "json", unescape: "c" },
};
