// go-swagger: each client method fills &runtime.ClientOperation{ ID: "x", Method: "POST", PathPattern: "/x", ... }.
import type { DialectPack, DialectRule } from "./types.js";

export const goSwaggerGo: DialectRule = {
  id: "go-swagger-operation",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  require: ["runtime\\.ClientOperation\\{"],
  verb: { re: "\\bMethod:\\s*\"([A-Z]+)\"" },
  path: { re: "\\bPathPattern:\\s*(\"[^\"]*\")", transform: "strip-quotes" },
  operationId: { re: "\\bID:\\s*\"([^\"]+)\"" },
};

export const goSwagger: DialectPack = {
  id: "go-swagger",
  testedVersions: [],
  rules: [goSwaggerGo],
  fixtures: [{ repo: "grafana/grafana-openapi-client-go", sha: "fcf0a80b71e91692524fa887f8e1197ad63cb41e", language: "go", expectRequests: 314, minAnswerKeyRecall: 1 }],
};
