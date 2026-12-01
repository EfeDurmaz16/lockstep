// oapi-codegen: each New<Op>Request function builds operationPath := fmt.Sprintf("/x/%s", p0) and
// sends http.NewRequest("GET", queryURL.String(), body).
import type { DialectPack, DialectRule } from "./types.js";

export const oapiCodegenGo: DialectRule = {
  id: "oapi-codegen-request",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  require: ["\\boperationPath\\s*:=", "\\bhttp\\.NewRequest(?:WithContext)?\\("],
  verb: { re: "\\bhttp\\.NewRequest(?:WithContext)?\\(\\s*(?:\\w+,\\s*)?(?:\"([A-Z]+)\"|http\\.Method(\\w+))", transform: "upper" },
  path: { re: "\\boperationPath\\s*:=\\s*fmt\\.Sprintf\\(\\s*(\"[^\"]*\")", transform: "printf-holes" },
};

export const oapiCodegen: DialectPack = {
  id: "oapi-codegen",
  testedVersions: ["2.3"],
  rules: [oapiCodegenGo],
  fixtures: [{ repo: "pinecone-io/go-pinecone", sha: "dd230f279996971cc7b9cd107ed4b0be0051ab66", language: "go", expectRequests: 96, minAnswerKeyRecall: 1 }],
};
