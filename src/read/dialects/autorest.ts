// AutoRest (Python): one module-level def build_<op>_request(...) per operation, with
// _url = "/v2/x/{id}" and return HttpRequest(method="GET", url=_url, ...).
import type { DialectPack, DialectRule } from "./types.js";

export const autorestPython: DialectRule = {
  id: "autorest-build-request",
  languages: ["python"],
  files: ["**/*.py"],
  unit: "function",
  require: ["\\bHttpRequest\\(\\s*method="],
  verb: { re: "\\bHttpRequest\\(\\s*method=\"([A-Z]+)\"" },
  // _url = "/v2/x", also wrapped in parentheses when the line is long, or kwargs.pop("template_url", "/v2/x").
  path: { re: "\\b_url\\s*=\\s*\\(?\\s*(?:kwargs\\.pop\\(\\s*\"template_url\"\\s*,\\s*)?(\"[^\"]*\"|'[^']*')", transform: "strip-quotes" },
};

export const autorest: DialectPack = {
  id: "autorest",
  testedVersions: ["3.9"],
  rules: [autorestPython],
  fixtures: [{ repo: "digitalocean/pydo", sha: "8858ba18d4d1027a632f9bb69bc75c49eb7876c1", language: "python", expectRequests: 903, minAnswerKeyRecall: 0.99 }],
};
