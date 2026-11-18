// OpenAPI Generator: one function per operation that names the path in a local and the verb next to
// it. Go: localVarHTTPMethod = http.MethodGet and localVarPath := localBasePath + "/x". Java:
// String localVarPath = "/x/{id}" and buildCall(..., localVarPath, "GET", ...) or invokeAPI. Python:
// param_serialize(method='GET', resource_path='/x'), the older call_api('/x', 'GET'), and the Xero
// template get_resource_url("/x") with call_api(url, "GET"). Ruby: local_var_path = '/x/{id}' and
// call_api(:GET, ...). PHP: $resourcePath = '/x' and new Request('GET', ...).
import type { DialectPack, DialectRule } from "./types.js";

export const openapiGo: DialectRule = {
  id: "openapi-generator-go",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  require: ["localVarHTTPMethod\\s*=", "localVarPath\\s*:="],
  verb: { re: "localVarHTTPMethod\\s*=\\s*http\\.Method(\\w+)", transform: "upper" },
  path: { re: "localVarPath\\s*:=\\s*localBasePath\\s*\\+\\s*(\"[^\"]*\")", transform: "strip-quotes" },
};

/** The Java template OpenAPI Generator inherited from Swagger Codegen; swagger-codegen.ts uses it too. */
export const openapiJava: DialectRule = {
  id: "openapi-generator-java",
  languages: ["java"],
  files: ["**/*.java"],
  unit: "function",
  require: ["\\bString\\s+localVarPath\\s*=", "\\b(?:buildCall|invokeAPI)\\("],
  verb: { re: "\\b(?:buildCall|invokeAPI)\\([^;]*?\\blocalVarPath\\s*,\\s*\"([A-Z]+)\"" },
  path: { re: "\\bString\\s+localVarPath\\s*=\\s*(\"[^\"]*\")", transform: "strip-quotes" },
};

export const openapiPython: DialectRule = {
  id: "openapi-generator-python",
  languages: ["python"],
  files: ["**/*.py"],
  unit: "function",
  require: ["\\b(?:param_serialize|call_api)\\("],
  verb: { re: "\\bmethod\\s*=\\s*['\"]([A-Z]+)['\"]|\\bcall_api\\(\\s*(?:'[^']*'|\"[^\"]*\"|\\w+)\\s*,\\s*['\"]([A-Z]+)['\"]" },
  path: { re: "\\bresource_path\\s*=\\s*('[^']*'|\"[^\"]*\")|\\bcall_api\\(\\s*('[^']*'|\"[^\"]*\")|\\bget_resource_url\\(\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
};

/** The Ruby template OpenAPI Generator inherited from Swagger Codegen; swagger-codegen.ts uses it too. */
export const openapiRuby: DialectRule = {
  id: "openapi-generator-ruby",
  languages: ["ruby"],
  files: ["lib/**/*.rb"],
  unit: "function",
  require: ["\\blocal_var_path\\s*=", "\\bcall_api\\("],
  verb: { re: "\\bcall_api\\(\\s*:([A-Z]+)" },
  path: { re: "\\blocal_var_path\\s*=\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
};

export const openapiPhp: DialectRule = {
  id: "openapi-generator-php",
  languages: ["php"],
  files: ["lib/**/*.php", "src/**/*.php"],
  unit: "function",
  require: ["\\$resourcePath\\s*=", "new\\s+Request\\("],
  verb: { re: "new\\s+Request\\(\\s*'([A-Z]+)'" },
  path: { re: "\\$resourcePath\\s*=\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
};

export const openapiGenerator: DialectPack = {
  id: "openapi-generator",
  testedVersions: ["7.17", "7.7", "5.2"],
  rules: [openapiGo, openapiJava, openapiPython, openapiRuby, openapiPhp],
  fixtures: [
    { repo: "ory/client-go", sha: "5b3efa6b5b9ac1a7c140d7cd8b14ac51ab21d687", language: "go", expectRequests: 179, minAnswerKeyRecall: 1 },
    { repo: "ory/client-java", sha: "cc2c7eb7bafadaf20b20c9d8831c065454451399", language: "java", expectRequests: 179, minAnswerKeyRecall: 1 },
    { repo: "ory/client-python", sha: "350faa55bd5b9318b13f75ae95b9c113fccf3ced", language: "python", expectRequests: 179, minAnswerKeyRecall: 1 },
    { repo: "XeroAPI/xero-python", sha: "dc16b8f183e87066b023b5e0e5eca90b3a9ab527", language: "python", expectRequests: 478, minAnswerKeyRecall: 0.99 },
    { repo: "lob/lob-ruby", sha: "75ea680fb38896ab36075d975dc344c9b2365d4b", language: "ruby", expectRequests: 83, minAnswerKeyRecall: 1 },
    { repo: "XeroAPI/xero-php-oauth2", sha: "aeba509e3b7e541ac0cc9de60f2ac4e8495469a2", language: "php", expectRequests: 478, minAnswerKeyRecall: 0.99 },
  ],
};
