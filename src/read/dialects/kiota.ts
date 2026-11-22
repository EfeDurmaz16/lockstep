// Kiota: one request builder per path. Go: the file's NewXRequestBuilderInternal passes the URL template
// ("{+baseurl}/organizations/{organization_name}{?q*}") to NewBaseRequestBuilder; each public method
// (Get, Post, Patch, Delete) calls its m.ToXRequestInformation helper, which names the verb
// (NewRequestInformationWithMethodAndUrlTemplateAndPathParameters(abs.GET, ...)), and sends what it built
// through m.BaseRequestBuilder.RequestAdapter.Send. Measured on hashicorp/go-tfe v2/api (Kiota 1.31).
import type { DialectPack, DialectRule } from "./types.js";

export const kiotaGo: DialectRule = {
  id: "kiota-go-request-builder",
  languages: ["go"],
  // Kiota names a builder whose name is too long after a hash ("24f69583...6fe.go"), so every Go file.
  files: ["**/*.go"],
  unit: "function",
  require: ["\\bRequestAdapter\\.Send\\w*\\(", "\\bm\\.To\\w+RequestInformation\\("],
  helper: "\\bm\\.(To\\w+RequestInformation)\\(",
  send: "\\bRequestAdapter\\.Send\\w*\\(",
  verb: { re: "\\bNewRequestInformationWithMethodAndUrlTemplateAndPathParameters\\(\\s*\\w+\\.([A-Z]+)\\b" },
  path: { re: "\\bNewBaseRequestBuilder\\(\\s*\\w+,\\s*(\"[^\"]*\")", scope: "file", transform: "brace-holes" },
};

export const kiota: DialectPack = {
  id: "kiota",
  testedVersions: ["1.31"],
  rules: [kiotaGo],
  fixtures: [{ repo: "hashicorp/go-tfe", sha: "55fa43504b980ba9a50d73a3e69772d1d6819239", language: "go", expectRequests: 515, minAnswerKeyRecall: 0.95 }],
};
