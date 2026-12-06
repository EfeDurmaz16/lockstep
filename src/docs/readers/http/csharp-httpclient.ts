// C# HttpClient: new HttpRequestMessage { Method = HttpMethod.Post, RequestUri = new Uri("..."), Headers = { { "Name", "value" } },
// Content = new StringContent("...") { Headers = { ContentType = new MediaTypeHeaderValue("application/json") } } }.
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const CSHARP_HTTPCLIENT: HttpReaderTemplate = {
  id: "csharp-httpclient",
  language: "csharp",
  require: [String.raw`HttpRequestMessage`],
  method: { re: String.raw`Method = (?:HttpMethod\.([A-Za-z]+)|new HttpMethod\("([A-Za-z]+)"\))`, default: "GET" },
  url: { re: String.raw`RequestUri = new Uri\(${DQ}\)` },
  headers: {
    re: String.raw`\{ ${DQ}, ${DQ} \}|(ContentType) = new MediaTypeHeaderValue\(${DQ}\)`,
    nameGroup: 1,
    valueGroup: 2,
    nameMap: { ContentType: "Content-Type" },
  },
  body: { re: String.raw`new StringContent\(${DQ}`, encoding: "json", unescape: "c" },
};
