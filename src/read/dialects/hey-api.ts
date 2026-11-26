// Hey API (openapi-ts): each SDK function sends (options?.client ?? client).get<...>({ url: '/x/{id}', ...options }).
import type { DialectPack, DialectRule } from "./types.js";

export const heyApiTs: DialectRule = {
  id: "hey-api-client",
  languages: ["ts"],
  files: ["**/*.gen.ts"],
  unit: "function",
  require: ["\\(\\s*options\\??\\.client\\s*\\?\\?\\s*[\\w.]+\\s*\\)\\.(?:get|post|put|patch|delete|head)\\b"],
  verb: { re: "\\(\\s*options\\??\\.client\\s*\\?\\?\\s*[\\w.]+\\s*\\)\\.(get|post|put|patch|delete|head)\\b", transform: "upper" },
  path: { re: "\\burl:\\s*(\"[^\"]*\"|'[^']*')", transform: "strip-quotes" },
};

export const heyApi: DialectPack = {
  id: "hey-api",
  testedVersions: ["0.97"],
  rules: [heyApiTs],
  fixtures: [{ repo: "kinde-oss/management-api-js", sha: "f73777c3d20dfb30926e8e96bb899cb53198e988", language: "ts", expectRequests: 189, minAnswerKeyRecall: 1 }],
};
