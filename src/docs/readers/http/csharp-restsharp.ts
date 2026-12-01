// C# RestSharp: new RestClient("url"), new RestRequest("", Method.Post), request.AddHeader, request.AddParameter(type, @"...", ParameterType.RequestBody).
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const CSHARP_RESTSHARP: HttpReaderTemplate = {
  id: "csharp-restsharp",
  language: "csharp",
  require: [String.raw`RestRequest\(`],
  method: { re: String.raw`Method\.([A-Za-z]+)`, default: "GET" },
  url: { re: String.raw`new RestClient\(${DQ}\)` },
  headers: { re: String.raw`request\.AddHeader\(${DQ}, ${DQ}\)`, nameGroup: 1, valueGroup: 2 },
  body: {
    re: String.raw`request\.AddParameter\("[^"]*", (?:@"((?:[^"]|"")*)"|${DQ}), ParameterType\.RequestBody\)`,
    encoding: "json",
    unescape: "csharp-verbatim",
  },
};
