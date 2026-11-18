// ogen: each send<Op> method writes the path as pathParts[0] = "/api/v1/apis/", pathParts[1] = encoded
// (a path parameter), ... and sends ht.NewRequest(ctx, "POST", u); the operation id is in the span
// attributes (otelogen.OperationID("addAPIs")).
import type { DialectPack, DialectRule } from "./types.js";

export const ogenGo: DialectRule = {
  id: "ogen-send",
  languages: ["go"],
  files: ["**/oas_client_gen.go"],
  unit: "function",
  require: ["\\bht\\.NewRequest\\(", "\\bpathParts\\[0\\]\\s*="],
  verb: { re: "\\bht\\.NewRequest\\(\\s*\\w+,\\s*\"([A-Z]+)\"" },
  path: { re: "(\\bpathParts\\[0\\][\\s\\S]*?)\\buri\\.AddPathParts\\(", transform: "join-args" },
  operationId: { re: "otelogen\\.OperationID\\(\"([^\"]+)\"\\)" },
};

export const ogen: DialectPack = {
  id: "ogen",
  testedVersions: ["1.24"],
  rules: [ogenGo],
  fixtures: [{ repo: "kinde-oss/kinde-go", sha: "0e4403b71b2cb8f34d9617221eeb117b5f145f62", language: "go", expectRequests: 184, minAnswerKeyRecall: 1 }],
};
