// OpenAPI Generator: one function per operation that names the path in a local and the verb next to
// it. Go: localVarHTTPMethod = http.MethodGet and localVarPath := localBasePath + "/x", or HashiCorp's
// template requestPath := "/v1/x" sent by sendRequestParseResponse(ctx, a.client, http.MethodGet, ...).
// TypeScript (typescript-axios): const localVarPath = `/x/{id}` and localVarRequestOptions = { method:
// 'GET', ... } in one parameter-creator property per operation. Java: String localVarPath = "/x/{id}" and
// buildCall(..., localVarPath, "GET", ...) or invokeAPI. Python: each public method of the 7.x template
// sends call_api(*_param) with what self._x_serialize() built from param_serialize(method='GET',
// resource_path='/x'); the older call_api('/x', 'GET'); the Xero template get_resource_url("/x") with
// call_api(url, "GET"); the 5.x python-prior template's self.x_endpoint = _Endpoint(settings={
// 'endpoint_path': '/x', 'http_method': 'GET' }). Ruby: local_var_path = '/x/{id}' and call_api(:GET, ...).
// PHP: $resourcePath = '/x' and new Request('GET', ...).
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

/** HashiCorp's Go templates (vault-client-go): the path in requestPath, the verb an argument of the send helper. */
export const openapiGoRequestPath: DialectRule = {
  id: "openapi-generator-go-request-path",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  require: ["\\brequestPath\\s*:=", "\\bsend\\w*Request\\w*(?:\\[|\\()"],
  send: "\\bsend\\w*Request\\w*(?:\\[|\\()",
  verb: { re: "\\bhttp\\.Method(\\w+)", transform: "upper" },
  path: { re: "\\brequestPath\\s*:=\\s*(\"[^\"]*\")", transform: "strip-quotes" },
};

/** typescript-axios: one property of the ...AxiosParamCreator object per operation. */
export const openapiTsAxios: DialectRule = {
  id: "openapi-generator-ts-axios",
  languages: ["ts"],
  files: ["**/*.ts"],
  unit: "function",
  require: ["\\bconst\\s+localVarPath\\s*=", "\\blocalVarRequestOptions\\s*=\\s*\\{\\s*method:"],
  verb: { re: "\\blocalVarRequestOptions\\s*=\\s*\\{\\s*method:\\s*'([A-Z]+)'" },
  path: { re: "\\bconst\\s+localVarPath\\s*=\\s*(`[^`]*`|'[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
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

/** The older templates, where the function that sends also names the path. A 7.x _x_serialize helper is read through its callers (openapiPythonHelper). */
export const openapiPython: DialectRule = {
  id: "openapi-generator-python",
  languages: ["python"],
  files: ["**/*.py"],
  unit: "function",
  require: ["\\b(?:param_serialize|call_api)\\("],
  exclude: ["^\\s*def\\s+_\\w+_serialize\\("],
  verb: { re: "\\bmethod\\s*=\\s*['\"]([A-Z]+)['\"]|\\bcall_api\\(\\s*(?:'[^']*'|\"[^\"]*\"|\\w+)\\s*,\\s*['\"]([A-Z]+)['\"]" },
  path: { re: "\\bresource_path\\s*=\\s*('[^']*'|\"[^\"]*\")|\\bcall_api\\(\\s*('[^']*'|\"[^\"]*\")|\\bget_resource_url\\(\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
};

/** The 7.x template: each public method sends call_api(*_param) with what its _x_serialize helper built. */
export const openapiPythonHelper: DialectRule = {
  id: "openapi-generator-python-serialize",
  languages: ["python"],
  files: ["**/*.py"],
  unit: "function",
  require: ["\\bself\\.api_client\\.call_api\\(", "\\bself\\._\\w+_serialize\\("],
  helper: "\\bself\\.(_\\w+_serialize)\\(",
  send: "\\bself\\.api_client\\.call_api\\(",
  verb: { re: "\\bmethod\\s*=\\s*['\"]([A-Z]+)['\"]" },
  path: { re: "\\bresource_path\\s*=\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
};

/** The 5.x python-prior template: every operation of an API class is an _Endpoint built in __init__. */
export const openapiPythonEndpoint: DialectRule = {
  id: "openapi-generator-python-endpoint",
  languages: ["python"],
  files: ["**/*.py"],
  unit: "function",
  multi: true,
  require: ["=\\s*_Endpoint\\(", "'endpoint_path':"],
  verb: { re: "'http_method':\\s*'([A-Z]+)'" },
  path: { re: "'endpoint_path':\\s*('[^']*'|\"[^\"]*\")", transform: "strip-quotes" },
  operationId: { re: "'operation_id':\\s*'([^']+)'" },
  impl: { re: "\\bself\\.(\\w+?)_endpoint\\s*=\\s*_Endpoint\\(" },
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
  testedVersions: ["7.18", "7.17", "7.7", "5.2"],
  rules: [openapiGo, openapiGoRequestPath, openapiTsAxios, openapiJava, openapiPython, openapiPythonHelper, openapiPythonEndpoint, openapiRuby, openapiPhp],
  fixtures: [
    { repo: "ory/client-go", sha: "5b3efa6b5b9ac1a7c140d7cd8b14ac51ab21d687", language: "go", expectRequests: 179, minAnswerKeyRecall: 1 },
    { repo: "hashicorp/vault-client-go", sha: "a0f17ccb92501f7b7ad1bf5188b404383f08a45f", language: "go", expectRequests: 907, minAnswerKeyRecall: 0.95 },
    { repo: "launchdarkly/api-client-typescript", sha: "3fa05e779180f4d79f3d9cd865f0b91d723a93bf", language: "ts", expectRequests: 405, minAnswerKeyRecall: 1 },
    { repo: "lob/lob-python", sha: "fd29e18a87074cdc84c2c3f0888c2d8917263f7a", language: "python", expectRequests: 79, minAnswerKeyRecall: 0.95 },
    { repo: "ory/client-java", sha: "cc2c7eb7bafadaf20b20c9d8831c065454451399", language: "java", expectRequests: 179, minAnswerKeyRecall: 1 },
    // Three public methods per operation (x, x_with_http_info, x_without_preload_content) send it.
    { repo: "ory/client-python", sha: "350faa55bd5b9318b13f75ae95b9c113fccf3ced", language: "python", expectRequests: 537, minAnswerKeyRecall: 1 },
    { repo: "XeroAPI/xero-python", sha: "dc16b8f183e87066b023b5e0e5eca90b3a9ab527", language: "python", expectRequests: 478, minAnswerKeyRecall: 0.99 },
    { repo: "lob/lob-ruby", sha: "75ea680fb38896ab36075d975dc344c9b2365d4b", language: "ruby", expectRequests: 83, minAnswerKeyRecall: 1 },
    { repo: "XeroAPI/xero-php-oauth2", sha: "aeba509e3b7e541ac0cc9de60f2ac4e8495469a2", language: "php", expectRequests: 478, minAnswerKeyRecall: 0.99 },
  ],
};
