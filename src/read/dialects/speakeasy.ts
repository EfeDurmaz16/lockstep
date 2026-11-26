// Speakeasy: one function per operation. TypeScript builds the path with pathToFunc("/x/{id}") and
// passes method and operationID in the request context; PHP builds it with Utils::generateUrl and
// sends a PSR-7 Request with the verb. Measured on Dwolla's two Speakeasy SDKs (readers R5).
import type { DialectPack, DialectRule } from "./types.js";

export const speakeasyTs: DialectRule = {
  id: "speakeasy-ts-func",
  languages: ["ts"],
  files: ["**/funcs/*.ts"],
  unit: "function",
  require: ["pathToFunc\\(", "_createRequest\\("],
  // The site is the _createRequest call, the line the evaluator names when it cannot follow the request object.
  send: "\\b_createRequest\\(",
  verb: { re: "\\bmethod:\\s*\"([A-Z]+)\"" },
  path: { re: "pathToFunc\\(\\s*(\"[^\"]*\"|'[^']*')", transform: "strip-quotes" },
  operationId: { re: "\\boperationID:\\s*\"([^\"]+)\"" },
};

export const speakeasyPhp: DialectRule = {
  id: "speakeasy-php-method",
  languages: ["php"],
  files: ["src/**/*.php"],
  unit: "function",
  require: ["Utils::generateUrl\\(", "Psr7\\\\Request\\("],
  verb: { re: "Psr7\\\\Request\\(\\s*'([A-Z]+)'" },
  path: { re: "generateUrl\\(\\s*\\$\\w+\\s*,\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
  operationId: { re: "new\\s+HookContext\\([^,]+,[^,]+,\\s*'([^']+)'" },
};

export const speakeasy: DialectPack = {
  id: "speakeasy",
  testedVersions: ["1.800", "2.943"],
  rules: [speakeasyTs, speakeasyPhp],
  fixtures: [
    { repo: "Dwolla/dwolla-typescript", sha: "0c72e8f7b26db46f86ea7af7c10b38bbb5558134", language: "ts", expectRequests: 82, minAnswerKeyRecall: 0.98 },
    { repo: "Dwolla/dwolla-php", sha: "48f6131c69cf06982910718f3437cb1bc7e0a461", language: "php", expectRequests: 82, minAnswerKeyRecall: 0.98 },
  ],
};
