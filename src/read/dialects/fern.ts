// Fern: TypeScript sends through core.fetcher({ url: core.url.join(base, "x/${id}"), method: "GET" });
// Go builds endpointURL := internal.EncodeURL(baseURL+"/x/%v", id) (core.EncodeURL before 1.0) and sends
// caller.Call(ctx, &internal.CallParams{ URL: endpointURL, Method: http.MethodGet, ... }) or, for a stream,
// streamer.Stream(ctx, &core.StreamParams{ ... }); Python sends
// self._client_wrapper.httpx_client.request(f"x/{jsonable_encoder(id)}", method="GET", ...) (or .stream);
// Java builds an OkHttp URL from addPathSegments("x") and addPathSegment(id) and sets .method("GET");
// PHP sends new JsonApiRequest(path: "x/{$id}", method: HttpMethod::GET). Fern repeats the verb and the
// path in its error helpers (handleNonStatusCodeError(..., "GET", "/x")); the rules read the request
// itself, never those strings.
import type { DialectPack, DialectRule } from "./types.js";

export const fernTs: DialectRule = {
  id: "fern-ts-fetcher",
  languages: ["ts"],
  files: ["**/*.ts"],
  unit: "function",
  // A binary endpoint passes a type argument: core.fetcher<core.BinaryResponse>({ ... }).
  require: ["\\bcore\\.fetcher(?:<[^()]*>)?\\s*\\(\\s*\\{"],
  verb: { re: "\\bcore\\.fetcher(?:<[^()]*>)?\\s*\\(\\s*\\{[\\s\\S]*?\\bmethod:\\s*\"([A-Z]+)\"" },
  path: { re: "\\burl:\\s*core\\.url\\.join\\([^\"'`]*?(\"[^\"]*\"|`[^`]*`|'[^']*')", transform: "dollar-holes" },
};

export const fernGo: DialectRule = {
  id: "fern-go-caller",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  // A streaming endpoint sends through streamer.Stream(ctx, &core.StreamParams{ ... }) instead.
  require: ["\\bendpointURL\\s*:=", "\\b(?:caller\\.Call|streamer\\.Stream)\\(", "\\b(?:Call|Stream)Params\\{"],
  send: "\\b(?:caller\\.Call|streamer\\.Stream)\\(",
  verb: { re: "\\b(?:Call|Stream)Params\\{[\\s\\S]*?\\bMethod:\\s*http\\.Method(\\w+)", transform: "upper" },
  path: { re: "\\bendpointURL\\s*:=\\s*(?:\\w+\\.EncodeURL\\(\\s*)?baseURL\\s*\\+\\s*(\"[^\"]*\")", transform: "printf-holes" },
};

/** Fern's Python generator from 4.x on: the path is the first argument of httpx_client.request or .stream. */
export const fernPython: DialectRule = {
  id: "fern-python-httpx",
  languages: ["python"],
  files: ["**/*.py"],
  unit: "function",
  require: ["\\b_client_wrapper\\.httpx_client\\.(?:request|stream)\\("],
  send: "\\bhttpx_client\\.(?:request|stream)\\(",
  verb: { re: "\\bhttpx_client\\.(?:request|stream)\\([\\s\\S]*?\\bmethod=\"([A-Z]+)\"" },
  path: { re: "\\bhttpx_client\\.(?:request|stream)\\(\\s*(f?\"[^\"]*\"|f?'[^']*')", transform: "brace-holes" },
};

export const fernJava: DialectRule = {
  id: "fern-java-okhttp",
  languages: ["java"],
  files: ["**/*.java"],
  unit: "function",
  require: ["\\.newBuilder\\(\\)\\s*\\.addPathSegments?\\(", "\\.method\\(\\s*\"[A-Z]+\""],
  verb: { re: "\\.method\\(\\s*\"([A-Z]+)\"" },
  path: { re: "\\.newBuilder\\(\\)((?:\\s*\\.addPathSegments?\\((?:[^()]|\\([^()]*\\))*\\))+)", transform: "join-args" },
};

export const fernPhp: DialectRule = {
  id: "fern-php-request",
  languages: ["php"],
  files: ["src/**/*.php"],
  unit: "function",
  require: ["new\\s+\\w*ApiRequest\\("],
  verb: { re: "\\bmethod:\\s*HttpMethod::([A-Z]+)" },
  // "admins/" . RawClient::encodePathParam($id) . "/away" (Fern PHP 1.x and later): the concat is part of the path.
  path: { re: "\\bpath:\\s*((?:\"[^\"]*\"|'[^']*')(?:\\s*\\.\\s*[^,\\n]+)?)", transform: "dollar-holes" },
};

export const fern: DialectPack = {
  id: "fern",
  testedVersions: ["3.107", "3.21", "2.21", "1.57", "5.41"],
  rules: [fernTs, fernGo, fernPython, fernJava, fernPhp],
  fixtures: [
    { repo: "getbrevo/brevo-node", sha: "4318c60e99e7426f293940a03918b7e61c6924da", language: "ts", expectRequests: 292, minAnswerKeyRecall: 0.99 },
    { repo: "polytomic/polytomic-go", sha: "b819d56f43016f8ba341b4b221435b15a5d578ad", language: "go", expectRequests: 206, minAnswerKeyRecall: 1 },
    { repo: "getbrevo/brevo-python", sha: "ec016d229bddbb05e02ceb16b138a6ff79bb59f6", language: "python", expectRequests: 584, minAnswerKeyRecall: 1 },
    { repo: "intercom/intercom-java", sha: "92e33b8109c52dbd1b2c8ed60cacb801e8cad91f", language: "java", expectRequests: 620, minAnswerKeyRecall: 1 },
    { repo: "getbrevo/brevo-php", sha: "bca763842f77608ef6b4336f1f47c9ead9a8fb81", language: "php", expectRequests: 292, minAnswerKeyRecall: 1 },
  ],
};
