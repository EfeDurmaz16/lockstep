import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { IN_MEMORY_BYTES, runPack } from "../src/read/dialects/run.js";
import { holeNameOf } from "../src/read/lex.js";
import type { DialectPack, DialectRule } from "../src/read/dialects/types.js";
import type { SourceFile } from "../src/read/files.js";
import type { LanguageId } from "../src/lang.js";

const dir = mkdtempSync(join(tmpdir(), "lockstep-dialect-run-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function file(rel: string, language: LanguageId, text: string): SourceFile {
  count += 1;
  const path = join(dir, `${count}-${rel.replace(/\//g, "_")}`);
  writeFileSync(path, text);
  return { path, rel, language, bytes: statSync(path).size, built: false, generatedHeader: false };
}

function pack(...rules: DialectRule[]): DialectPack {
  return { id: "openapi-generator", testedVersions: [], rules, fixtures: [] };
}

const goRule: DialectRule = {
  id: "test-go",
  languages: ["go"],
  files: ["**/*.go"],
  unit: "function",
  require: ["localVarPath\\s*:="],
  verb: { re: "localVarHTTPMethod\\s*=\\s*http\\.Method(\\w+)", transform: "upper" },
  path: { re: "localVarPath\\s*:=\\s*(\"[^\"]*\")", transform: "strip-quotes" },
};

function routes(output: ReturnType<typeof runPack>): string[] {
  return output.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`);
}

describe("runPack", () => {
  it("reads one request per unit that holds every require pattern, with dialect provenance and the rule in via", () => {
    const go = file("api_pets.go", "go", [
      "func (a *PetsApi) GetPet(id string) error {",
      "\tlocalVarHTTPMethod = http.MethodGet",
      '\tlocalVarPath := "/pets/{petId}"',
      "\treturn nil",
      "}",
      "func (a *PetsApi) Helper() error {",
      "\tlocalVarHTTPMethod = http.MethodPost",
      "\treturn nil",
      "}",
    ].join("\n"));
    const out = runPack(pack(goRule), [go]);
    expect(out.producer).toBe("dialect");
    expect(out.unread).toEqual([]);
    expect(out.requests).toHaveLength(1);
    const fact = out.requests[0]!;
    expect(fact).toMatchObject({
      verb: "GET",
      pathTemplate: "/pets/{petId}",
      shape: "GET /pets/{}",
      impl: "PetsApi.GetPet",
      site: { file: "api_pets.go", line: 3 },
      provenance: { verb: "dialect", path: "dialect" },
      language: "go",
      region: "pets",
      segments: [{ lit: "pets" }, { hole: "petId" }],
      prefixUnknown: false,
      paramsOpen: true,
      alternatives: 1,
    });
    expect(fact.via).toEqual([{ at: { file: "api_pets.go", line: 3 }, symbol: "PetsApi.GetPet", rule: "test-go" }]);
    expect(fact.id).toMatch(/^rq_[0-9a-f]{12}$/);
  });

  it("skips files the rule's patterns do not cover, and units an exclude pattern matches", () => {
    const text = ["func A() {", "\tlocalVarHTTPMethod = http.MethodGet", '\tlocalVarPath := "/a"', "}", "func B() {", "\t// generated error helper", "\tlocalVarHTTPMethod = http.MethodGet", '\tlocalVarPath := "/b"', "}"].join("\n");
    const outside = runPack(pack({ ...goRule, files: ["api/*.go"] }), [file("lib/api.go", "go", text)]);
    expect(outside.requests).toEqual([]);
    const excluded = runPack(pack({ ...goRule, exclude: ["generated error helper"] }), [file("api.go", "go", text)]);
    expect(routes(excluded)).toEqual(["GET /a"]);
  });

  it("gives an unread site when only the verb or only the path is read", () => {
    const go = file("api.go", "go", [
      "func OnlyVerb() {",
      "\tlocalVarHTTPMethod = http.MethodDelete",
      "\tlocalVarPath := basePath",
      "}",
      "func OnlyPath() {",
      '\tlocalVarPath := "/stores/{storeId}/orders"',
      "}",
    ].join("\n"));
    const rule: DialectRule = { ...goRule, path: { re: "localVarPath\\s*:=\\s*(\"[^\"]*\"|\\w+)", transform: "strip-quotes" } };
    const out = runPack(pack(rule), [go]);
    expect(out.requests).toEqual([]);
    expect(out.unread.map((site) => ({ reason: site.reason, line: site.site.line, impl: site.impl, prefix: site.pathPrefix, callee: site.callee }))).toEqual([
      { reason: "dynamic-path", line: 2, impl: "OnlyVerb", prefix: undefined, callee: "test-go" },
      { reason: "verb-unknown", line: 6, impl: "OnlyPath", prefix: "/stores", callee: "test-go" },
    ]);
    expect(out.unread[1]!.snippet).toBe('localVarPath := "/stores/{storeId}/orders"');
  });

  it("pairs verbs and paths by order in a multi rule, and an extra path is unread", () => {
    const ts = file("src/resources/files.ts", "ts", [
      "export class Files {",
      "  sync(id: string) {",
      "    this._client.post(`/files/${encodeURIComponent(id)}/sync`);",
      "    return this._client.get('/files');",
      "  }",
      "  odd() {",
      "    return this._client.request('/files/odd');",
      "  }",
      "}",
    ].join("\n"));
    const rule: DialectRule = {
      id: "test-multi",
      languages: ["ts"],
      files: ["src/**/*.ts"],
      unit: "function",
      multi: true,
      require: ["this\\._client\\."],
      verb: { re: "this\\._client\\.(get|post)\\(", transform: "upper" },
      path: { re: "this\\._client\\.\\w+\\(\\s*(`[^`]*`|'[^']*')", transform: "dollar-holes" },
    };
    const out = runPack(pack(rule), [ts]);
    expect(routes(out)).toEqual(["POST /files/{id}/sync", "GET /files"]);
    expect(out.unread.map((site) => `${site.reason} ${site.pathPrefix}`)).toEqual(["verb-unknown /files/odd"]);
  });

  it("reads a request once, from the innermost unit, when units nest", () => {
    const ts = file("a.ts", "ts", ["function outer() {", "  function inner() {", "    return send('GET', '/inner');", "  }", "  return inner();", "}"].join("\n"));
    const rule: DialectRule = { id: "t", languages: ["ts"], files: ["*.ts"], unit: "function", require: ["send\\("], verb: { re: "send\\('(\\w+)'" }, path: { re: "send\\('\\w+',\\s*('[^']*')", transform: "strip-quotes" } };
    const out = runPack(pack(rule), [ts]);
    expect(out.requests.map((fact) => `${fact.impl} ${fact.verb} ${fact.pathTemplate}`)).toEqual(["inner GET /inner"]);
  });

  it("removes stripPrefix, applies replace then map, and uses default, const verbs and operationId", () => {
    const go = file("api.go", "go", [
      "func GetAccount() {",
      '\tlocalVarHttpMethod = strings.ToUpper("Get")',
      '\tlocalVarPath := a.client.cfg.BasePath + "/account"',
      '\top := "getAccount"',
      "}",
      "func NoVerb() {",
      '\tlocalVarPath := a.client.cfg.BasePath + "/ping"',
      "}",
    ].join("\n"));
    const rule: DialectRule = {
      id: "test-strip",
      languages: ["go"],
      files: ["*.go"],
      unit: "function",
      require: ["localVarPath"],
      verb: { re: 'ToUpper\\("(\\w+)"\\)', map: { Get: "GET" }, default: "HEAD" },
      path: { re: "localVarPath\\s*:=\\s*(.+)$", transform: "strip-quotes", replace: [["^/account$", "/v3/account"]] },
      stripPrefix: "a.client.cfg.BasePath + ",
      operationId: { re: 'op := "(\\w+)"' },
    };
    const out = runPack(pack(rule), [go]);
    expect(out.requests.map((fact) => [fact.verb, fact.pathTemplate, fact.operationId, fact.provenance.operationId])).toEqual([
      ["GET", "/v3/account", "getAccount", "dialect"],
      ["HEAD", "/ping", undefined, undefined],
    ]);
    const constant = runPack(pack({ ...rule, id: "c", verb: { const: "POST" } }), [go]);
    expect(routes(constant)).toEqual(["POST /v3/account", "POST /ping"]);
  });

  it("reads a capture from the file or from the class that holds the unit", () => {
    const go = file("org_builder.go", "go", [
      "func NewOrgRequestBuilder(adapter RequestAdapter) *OrgRequestBuilder {",
      '\treturn NewBaseRequestBuilder(adapter, "{+baseurl}/orgs/{org}{?per_page*}")',
      "}",
      "func (m *OrgRequestBuilder) ToGetRequestInformation(ctx context.Context) *RequestInformation {",
      "\treturn NewRequestInformationWithMethodAndUrlTemplate(abs.GET, m.UrlTemplate)",
      "}",
      "func (m *OrgRequestBuilder) ToPatchRequestInformation(ctx context.Context) *RequestInformation {",
      "\treturn NewRequestInformationWithMethodAndUrlTemplate(abs.PATCH, m.UrlTemplate)",
      "}",
    ].join("\n"));
    const rule: DialectRule = {
      id: "test-file-scope",
      languages: ["go"],
      files: ["*.go"],
      unit: "function",
      require: ["RequestInformationWithMethod"],
      verb: { re: "abs\\.(\\w+)" },
      path: { re: 'NewBaseRequestBuilder\\(\\w+, ("[^"]*")\\)', scope: "file", transform: "brace-holes" },
    };
    const out = runPack(pack(rule), [go]);
    expect(out.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} @${fact.site.line}`)).toEqual(["GET /orgs/{org} @5", "PATCH /orgs/{org} @8"]);

    const java = file("Users.java", "java", [
      "@Path(\"/users/{id}\")",
      "public class Users {",
      "    @GET",
      "    public User get(String id) {",
      "        return call();",
      "    }",
      "}",
    ].join("\n"));
    const classRule: DialectRule = { id: "test-class-scope", languages: ["java"], files: ["*.java"], unit: "function", require: ["@GET"], verb: { re: "@(GET|POST)\\b" }, path: { re: '@Path\\("([^"]*)"\\)', scope: "class" } };
    expect(routes(runPack(pack(classRule), [java]))).toEqual([]);
    expect(routes(runPack(pack({ ...classRule, path: { ...classRule.path, scope: "file" } }), [java]))).toEqual(["GET /users/{id}"]);
  });

  it("reads the whole file, or top-level statements, as units", () => {
    const python = file("dropbox/files.py", "python", ['list_folder = bb.Route(', '    "list_folder",', "    1,", ")", 'copy_v2 = bb.Route(', '    "copy",', "    2,", ")"].join("\n"));
    const statements: DialectRule = {
      id: "test-statement",
      languages: ["python"],
      files: ["dropbox/files.py"],
      unit: "statement",
      require: ["bb\\.Route\\("],
      verb: { const: "POST" },
      path: { re: 'bb\\.Route\\(\\s*"([^"]+)",\\s*(\\d+)', transform: "join-args", replace: [["/1$", ""], ["/(\\d+)$", "_v$1"], ["^", "files/"]] },
    };
    expect(out(runPack(pack(statements), [python]))).toEqual(["POST /files/list_folder list_folder", "POST /files/copy_v2 copy_v2"]);
    const whole: DialectRule = { ...statements, id: "test-file", unit: "file", multi: true };
    expect(out(runPack(pack(whole), [python]))).toEqual(["POST /files/list_folder dropbox/files.py", "POST /files/copy_v2 dropbox/files.py"]);
    function out(output: ReturnType<typeof runPack>): string[] {
      return output.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`);
    }
  });

  it("drops a URL fragment from a path", () => {
    const ts = file("src/funcs/verify.ts", "ts", ["async function $do() {", '  const path = pathToFunc("/funding-sources/{id}/micro-deposits#verify")();', '  return client._createRequest({ method: "POST", path });', "}"].join("\n"));
    const rule: DialectRule = { id: "t", languages: ["ts"], files: ["**/funcs/*.ts"], unit: "function", require: ["pathToFunc"], verb: { re: 'method: "(\\w+)"' }, path: { re: 'pathToFunc\\(("[^"]*")\\)', transform: "strip-quotes" } };
    expect(routes(runPack(pack(rule), [ts]))).toEqual(["POST /funding-sources/{id}/micro-deposits"]);
  });

  it("sites a fact at the call that sends it when the rule names that call, else at its path", () => {
    const ts = file("src/funcs/get.ts", "ts", ["async function $do() {", '  const path = pathToFunc("/accounts/{id}")();', "  const headers = {};", '  return client._createRequest({ method: "GET", path });', "}"].join("\n"));
    const rule: DialectRule = { id: "t", languages: ["ts"], files: ["**/funcs/*.ts"], unit: "function", require: ["pathToFunc"], verb: { re: 'method: "(\\w+)"' }, path: { re: 'pathToFunc\\(("[^"]*")\\)', transform: "strip-quotes" } };
    expect(runPack(pack(rule), [ts]).requests.map((fact) => fact.site.line)).toEqual([2]);
    expect(runPack(pack({ ...rule, send: "\\._createRequest\\(" }), [ts]).requests.map((fact) => fact.site.line)).toEqual([4]);
    // A send pattern the unit does not hold leaves the path's line.
    expect(runPack(pack({ ...rule, send: "\\.execute\\(" }), [ts]).requests.map((fact) => fact.site.line)).toEqual([2]);
  });

  it("reads verb and path from the helper the unit calls; the fact is the unit's, with the helper in via", () => {
    const python = file("ory_client/api/identity_api.py", "python", [
      "class IdentityApi:",
      "    def get_identity(self, id):",
      "        _param = self._get_identity_serialize(id=id)",
      "        response_data = self.api_client.call_api(*_param)",
      "        return response_data",
      "",
      "    def get_identity_with_http_info(self, id):",
      "        _param = self._get_identity_serialize(id=id)",
      "        return self.api_client.call_api(*_param)",
      "",
      "    def list_identities(self):",
      "        _param = self._list_identities_serialize()",
      "        return self.api_client.call_api(*_param)",
      "",
      "    def _get_identity_serialize(self, id):",
      "        return self.api_client.param_serialize(",
      "            method='GET',",
      "            resource_path='/admin/identities/{id}',",
      "        )",
    ].join("\n"));
    const rule: DialectRule = {
      id: "t-helper",
      languages: ["python"],
      files: ["**/*.py"],
      unit: "function",
      require: ["self\\.api_client\\.call_api\\("],
      helper: "self\\.(_\\w+_serialize)\\(",
      send: "self\\.api_client\\.call_api\\(",
      verb: { re: "method='(\\w+)'" },
      path: { re: "resource_path='([^']*)'" },
    };
    const out = runPack(pack(rule), [python]);
    // list_identities calls a helper the file does not hold: nothing is read for it.
    expect(out.requests.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl} @${fact.site.line} via ${fact.via.map((step) => `${step.symbol}@${step.at.line}`).join(" > ")}`)).toEqual([
      "GET /admin/identities/{id} IdentityApi.get_identity @4 via IdentityApi.get_identity@4 > IdentityApi._get_identity_serialize@18",
      "GET /admin/identities/{id} IdentityApi.get_identity_with_http_info @9 via IdentityApi.get_identity_with_http_info@9 > IdentityApi._get_identity_serialize@18",
    ]);
    expect(out.unread).toEqual([]);
  });

  it("reads a file above the in-memory limit through the streaming pass", () => {
    const lines: string[] = ["class DropletsOperations:"];
    let n = 0;
    let size = lines[0]!.length;
    while (size < IN_MEMORY_BYTES + 1024) {
      const add = [`    def build_op_${n}_request(self, droplet_id: str, **kwargs: Any) -> HttpRequest:`, `        _url = "/v2/droplets/{droplet_id}/op${n}"`, '        return HttpRequest(method="GET", url=_url, **kwargs)', ""];
      lines.push(...add);
      size += add.join("\n").length + 1;
      n += 1;
    }
    const big = file("src/pydo/operations/_operations.py", "python", lines.join("\n"));
    expect(big.bytes).toBeGreaterThan(IN_MEMORY_BYTES);
    const rule: DialectRule = { id: "t", languages: ["python"], files: ["**/*.py"], unit: "function", require: ["HttpRequest\\("], verb: { re: 'method="(\\w+)"' }, path: { re: '_url = ("[^"]*")', transform: "strip-quotes" } };
    const out = runPack(pack(rule), [big]);
    expect(out.requests).toHaveLength(n);
    expect(out.requests[n - 1]).toMatchObject({ pathTemplate: `/v2/droplets/{droplet_id}/op${n - 1}`, impl: `DropletsOperations.build_op_${n - 1}_request`, site: { line: 2 + 4 * (n - 1) + 1 } });
  });
});

describe("capture transforms", () => {
  function one(text: string, transform: NonNullable<DialectRule["path"]["transform"]>, re = "PATH\\((.*)\\)$"): string[] {
    const ts = file("t.ts", "ts", `function f() {\n  return send("GET", PATH(${text}))\n}`);
    const rule: DialectRule = { id: "t", languages: ["ts"], files: ["*.ts"], unit: "function", require: ["send"], verb: { re: 'send\\("(\\w+)"' }, path: { re, transform } };
    return routes(runPack(pack(rule), [ts])).map((route) => route.slice(4));
  }

  it("upper", () => {
    const ts = file("t.ts", "ts", "function f() {\n  return http.MethodPatch('/x')\n}");
    const rule: DialectRule = { id: "t", languages: ["ts"], files: ["*.ts"], unit: "function", require: ["Method"], verb: { re: "http\\.Method(\\w+)", transform: "upper" }, path: { re: "('[^']*')", transform: "strip-quotes" } };
    expect(routes(runPack(pack(rule), [ts]))).toEqual(["PATCH /x"]);
  });
  it("strip-quotes joins literals and turns operands into holes", () => expect(one(`"/x/" + encodeURIComponent(userId) + "/y"`, "strip-quotes")).toEqual(["/x/{userId}/y"]));
  it("dollar-holes reads template strings and PHP interpolation", () => {
    expect(one("`/a/${core.url.encodePathParam(campaignId, errors.E)}/b`", "dollar-holes")).toEqual(["/a/{campaignId}/b"]);
    expect(one('"/a/{$campaignId}/b/$id"', "dollar-holes")).toEqual(["/a/{campaignId}/b/{id}"]);
  });
  it("printf-holes", () => expect(one(`"accounts/%s/items/%d"`, "printf-holes")).toEqual(["/accounts/{arg1}/items/{arg2}"]));
  it("brace-holes drops URI-template operators and keeps names", () => {
    expect(one(`"{+baseurl}/repos/{owner}/{repo}/issues{?state*,labels}"`, "brace-holes")).toEqual(["/repos/{owner}/{repo}/issues"]);
    expect(one(`f"/files/{self._id(file_id)}"`, "brace-holes")).toEqual(["/files/{file_id}"]);
  });
  it("colon-holes", () => expect(one(`'/users/:userId/posts/:postId'`, "colon-holes")).toEqual(["/users/{userId}/posts/{postId}"]));
  it("join-args reads a call chain, indexed assignments and several groups", () => {
    expect(one(`.addPathSegments("calls").addPathSegment(request.getCallId()).addPathSegments("recording")`, "join-args")).toEqual(["/calls/{callId}/recording"]);
    expect(one(`pathParts[0] = "/apis/"; pathParts[1] = encoded; pathParts[2] = "/scopes/"; pathParts[3] = encoded`, "join-args")).toEqual(["/apis/{encoded}/scopes/{encoded2}"]);
    expect(one(`x Namespace: "files", Route: "list_folder"`, "join-args", 'Namespace: "(\\w+)", Route: "([^"]+)"')).toEqual(["/files/list_folder"]);
  });
  it("names a hole after the first argument of a call, else the last identifier", () => {
    expect(holeNameOf("encodeURIComponent(id)")).toBe("id");
    expect(holeNameOf("this.account.id")).toBe("id");
    expect(holeNameOf("request.getCallId()")).toBe("callId");
  });
});
