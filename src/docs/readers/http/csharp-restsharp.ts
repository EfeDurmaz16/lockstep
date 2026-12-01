// C# RestSharp: new RestClient("url"), new RestRequest("", Method.Post), request.AddHeader, request.AddParameter(type, @"...", ParameterType.RequestBody).
import { DQ } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

export const CSHARP_RESTSHARP: HttpReaderTemplate = {
  id: "csharp-restsharp",
  language: "csharp",
  require: [String.raw`RestRequest\(`],
  method: { re: String.raw`Method\.([A-Za-z]+)`, default: "GET" },
  url: { re: String.raw`new RestClient(?:Options)?\(${DQ}\)` },
  headers: { re: String.raw`request\.AddHeader\(${DQ}, ${DQ}\)`, nameGroup: 1, valueGroup: 2 },
  // The body as a verbatim @"..." string or a regular "..." string with \" and \n escapes (httpsnippet and
  // snippetz write the regular form, which Fern and ReadMe pages ship), through AddParameter(..., RequestBody),
  // AddJsonBody or AddStringBody.
  body: {
    re: String.raw`request\.(?:AddParameter\("[^"]*", (?:@"((?:[^"]|"")*)"|${DQ}), ParameterType\.RequestBody\)|Add(?:Json|String)Body\((?:@"((?:[^"]|"")*)"|${DQ}))`,
    encoding: "json",
    unescape: "csharp-verbatim",
    groupUnescape: { 1: "csharp-verbatim", 2: "c", 3: "csharp-verbatim", 4: "c" },
  },
};
