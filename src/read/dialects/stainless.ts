// Stainless: TypeScript resources call this._client.get|post|put|patch|delete|getAPIList(path, ...),
// the verb of getAPIList is GET unless its options say method: 'post'; Python resources call
// self._get|_post|..|_get_api_list(path, ...); Go services build path (a literal, fmt.Sprintf or
// requestconfig.FormatPath) and call requestconfig.ExecuteNewRequest or NewRequestConfig with
// http.MethodX. Castiron (OpenAI) writes the same three idioms (castiron.ts reuses these rules).
import type { DialectPack, DialectRule } from "./types.js";

export const stainlessTs: DialectRule = {
  id: "stainless-ts-client",
  languages: ["ts"],
  files: ["src/resources/**/*.ts", "src/**/resources/**/*.ts"],
  unit: "function",
  multi: true,
  // this._client.post<T>(path, ...), also written across lines: this._client\n  .post<T>(\n  path
  require: ["this\\._client\\s*\\.(?:get|post|put|patch|delete|getAPIList)\\b"],
  verb: {
    re: "this\\._client\\s*\\.(?:getAPIList\\b(?:(?!;\\s*$)[\\s\\S])*?\\bmethod:\\s*'(\\w+)'|(getAPIList|get|post|put|patch|delete)\\s*(?:<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>)?\\s*\\()",
    transform: "upper",
    map: { GETAPILIST: "GET" },
  },
  path: {
    re: "this\\._client\\s*\\.(?:getAPIList|get|post|put|patch|delete)\\s*(?:<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>)?\\s*\\(\\s*((?:path)?`[^`]*`|'[^']*'|\"[^\"]*\")",
    transform: "dollar-holes",
  },
};

export const stainlessPython: DialectRule = {
  id: "stainless-py-client",
  languages: ["python"],
  files: ["src/*/resources/**/*.py", "src/*/*/resources/**/*.py"],
  unit: "function",
  multi: true,
  require: ["self\\._(?:get|post|put|patch|delete|get_api_list)\\("],
  verb: {
    re: "self\\._(?:get_api_list\\((?:(?!\\n\\s*\\)\\s*$)[\\s\\S])*?\\bmethod=\"(\\w+)\"|(get_api_list|get|post|put|patch|delete)\\()",
    transform: "upper",
    map: { GET_API_LIST: "GET" },
  },
  // The path is a literal, an f-string or path_template("/x/{id}", id=id), maybe after a "# type: ignore" comment.
  path: { re: "self\\._(?:get_api_list|get|post|put|patch|delete)\\(\\s*(?:#[^\\n]*\\n\\s*)?(?:path_template\\(\\s*)?(f?\"[^\"]*\"|f?'[^']*')", transform: "brace-holes" },
};

export const stainlessGo: DialectRule = {
  id: "stainless-go-request",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  multi: true,
  require: ["requestconfig\\.(?:ExecuteNewRequest|NewRequestConfig)\\("],
  verb: { re: "requestconfig\\.(?:ExecuteNewRequest|NewRequestConfig)\\(\\s*\\w+,\\s*http\\.Method(\\w+)", transform: "upper" },
  // path := "x" or FormatPath("x/%s", id) or fmt.Sprintf(...), or the same written as the request's third argument.
  path: {
    re: "\\bpath\\s*:?=\\s*(?:requestconfig\\.FormatPath\\(|fmt\\.Sprintf\\()?\\s*(\"[^\"]*\")|requestconfig\\.(?:ExecuteNewRequest|NewRequestConfig)\\(\\s*\\w+,\\s*http\\.Method\\w+,\\s*(?:requestconfig\\.FormatPath\\(|fmt\\.Sprintf\\()?\\s*(\"[^\"]*\")",
    transform: "printf-holes",
  },
};

export const stainless: DialectPack = {
  id: "stainless",
  // Stainless writes no generator version into the SDK.
  testedVersions: [],
  rules: [stainlessTs, stainlessPython, stainlessGo],
  fixtures: [
    { repo: "cloudflare/cloudflare-typescript", sha: "0eb9ef0ea40c1fe38e4b19be92f41bd7466bc1d6", language: "ts", expectRequests: 2759, minAnswerKeyRecall: 0.97 },
    { repo: "cloudflare/cloudflare-python", sha: "f9186cff279be0930e666b047e09823a3b9fc952", language: "python", expectRequests: 5536, minAnswerKeyRecall: 0.98 },
    { repo: "cloudflare/cloudflare-go", sha: "d2f77a066fb7efbdb1572d2b0ac52dc4fa248ffb", language: "go", expectRequests: 2747, minAnswerKeyRecall: 0.96 },
  ],
};
