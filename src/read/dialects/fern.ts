// Fern: TypeScript sends through core.fetcher({ url: core.url.join(base, "x/${id}"), method: "GET" });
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
  require: ["\\bcore\\.fetcher\\s*\\(\\s*\\{"],
  verb: { re: "\\bcore\\.fetcher\\s*\\(\\s*\\{[\\s\\S]*?\\bmethod:\\s*\"([A-Z]+)\"" },
  path: { re: "\\burl:\\s*core\\.url\\.join\\([^\"'`]*?(\"[^\"]*\"|`[^`]*`|'[^']*')", transform: "dollar-holes" },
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
  path: { re: "\\bpath:\\s*(\"[^\"]*\"|'[^']*'(?:\\s*\\.\\s*[^,\\n]+)?)", transform: "dollar-holes" },
};

export const fern: DialectPack = {
  id: "fern",
  testedVersions: ["3.107", "3.21", "2.21"],
  rules: [fernTs, fernJava, fernPhp],
  fixtures: [
    { repo: "getbrevo/brevo-node", sha: "4318c60e99e7426f293940a03918b7e61c6924da", language: "ts", expectRequests: 291, minAnswerKeyRecall: 0.99 },
    { repo: "intercom/intercom-java", sha: "92e33b8109c52dbd1b2c8ed60cacb801e8cad91f", language: "java", expectRequests: 620, minAnswerKeyRecall: 1 },
    { repo: "getbrevo/brevo-php", sha: "bca763842f77608ef6b4336f1f47c9ead9a8fb81", language: "php", expectRequests: 292, minAnswerKeyRecall: 1 },
  ],
};
