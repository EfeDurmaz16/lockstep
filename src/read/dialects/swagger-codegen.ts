// Swagger Codegen 2.4: Go sets localVarHttpMethod = strings.ToUpper("Get") and
// localVarPath := a.client.cfg.BasePath + "/x" in one function per operation; Java and Ruby use the
// templates OpenAPI Generator later inherited (openapi-generator.ts holds those rules).
import { openapiJava, openapiRuby } from "./openapi-generator.js";
import type { DialectPack, DialectRule } from "./types.js";

export const swaggerGo: DialectRule = {
  id: "swagger-codegen-go",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  require: ["localVarHttpMethod\\s*=", "localVarPath\\s*:="],
  verb: { re: "localVarHttpMethod\\s*=\\s*strings\\.ToUpper\\(\"(\\w+)\"\\)", transform: "upper" },
  path: { re: "localVarPath\\s*:=\\s*a\\.client\\.cfg\\.BasePath\\s*\\+\\s*(\"[^\"]*\")", transform: "strip-quotes" },
};

export const swaggerCodegen: DialectPack = {
  id: "swagger-codegen",
  testedVersions: ["2.4"],
  rules: [swaggerGo, openapiJava, openapiRuby],
  fixtures: [
    { repo: "getbrevo/brevo-go", sha: "26055debcb4cd113dd0f6ec797fff21ab8ab79a3", language: "go", expectRequests: 234, minAnswerKeyRecall: 1 },
    { repo: "getbrevo/brevo-java", sha: "0ba8f4867fe5a8fca4f599049bafc486ae6c237d", language: "java", expectRequests: 281, minAnswerKeyRecall: 1 },
    { repo: "getbrevo/brevo-ruby", sha: "49ca2f0b481a04133da5e746eb0c7da0e06d4d88", language: "ruby", expectRequests: 276, minAnswerKeyRecall: 1 },
  ],
};
