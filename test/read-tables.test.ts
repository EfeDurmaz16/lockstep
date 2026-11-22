import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProducerOutput } from "../src/read/assemble.js";
import { listSourceFiles } from "../src/read/files.js";
import { lexSource } from "../src/read/lex.js";
import { readTables, TABLE_RULES, type TableRule } from "../src/read/tables.js";
import { withFixtureCopy } from "./helpers/read.js";

const DIR = resolve("test/fixtures/read/tables");

/** The table producer over a fixture folder, read from a copy so `.ts.txt` snippets are TypeScript there. */
function tablesOf(name: string, rules?: readonly TableRule[]): ProducerOutput {
  return withFixtureCopy(resolve(DIR, name), (copy) => readTables(listSourceFiles(copy).files, rules));
}

function routes(output: ProducerOutput): string[] {
  return output.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`);
}

describe("readTables", () => {
  it("reads ldcli's generated OperationData records: verb and path literal, the command as impl, one via step", () => {
    const out = tablesOf("ldcli");
    expect(out.producer).toBe("table");
    expect(routes(out)).toEqual(["POST /api/v2/tokens", "GET /api/v2/usage/sdk-versions/details", "POST /api/v2/announcements", "POST /api/v2/approval-requests", "GET /api/v2/code-refs/statistics"]);
    expect(out.requests.map((fact) => fact.impl)).toEqual([
      "gen_AccessTokensResourceCmd.create",
      "gen_AccountUsageBetaResourceCmd.get-sdk-versions-details",
      "gen_AnnouncementsResourceCmd.create-public",
      "gen_ApprovalRequestsResourceCmd.create",
      "gen_CodeRefsResourceCmd.get-root-statistic",
    ]);
    const first = out.requests[0]!;
    expect(first).toMatchObject({
      site: { file: "cmd/resources/resource_cmds.go", line: 16 },
      provenance: { verb: "literal", path: "literal" },
      via: [{ at: { file: "cmd/resources/resource_cmds.go", line: 16 }, symbol: "gen_AccessTokensResourceCmd.create", rule: "record-method-path" }],
      language: "go",
      shape: "POST /api/v2/tokens",
      segments: [{ lit: "api" }, { lit: "v2" }, { lit: "tokens" }],
      paramsOpen: true,
      prefixUnknown: false,
      alternatives: 1,
    });
    expect(first.id).toMatch(/^rq_[0-9a-f]{12}$/);
    expect(out.unread).toEqual([]);
  });

  it("reads octokit's endpoints.ts route strings as list elements, named by their keys", () => {
    const out = tablesOf("octokit");
    expect(out.requests).toHaveLength(8);
    expect(out.requests.every((fact) => fact.via[0]?.rule === "route-string")).toBe(true);
    expect(out.requests[0]).toMatchObject({ verb: "POST", pathTemplate: "/orgs/{org}/actions/runners/{runner_id}/labels", impl: "Endpoints.actions.addCustomLabelsToSelfHostedRunnerForOrg", site: { file: "src/generated/endpoints.ts", line: 8 } });
    // The renamed alias keeps its own name; the strings of its decoration are not routes.
    expect(out.requests.find((fact) => fact.impl === "Endpoints.actions.getRepoPermissions")).toMatchObject({ verb: "GET", pathTemplate: "/repos/{owner}/{repo}/actions/permissions" });
    expect(routes(out)).not.toContain("GET /actions");
  });

  it("reads Notion's descriptor objects: method in lower case, path given as a function, parameter lists", () => {
    const out = tablesOf("notion");
    expect(routes(out)).toEqual(["POST /pages", "GET /pages/{page_id}", "POST /pages/{page_id}/move", "GET /pages/{page_id}/properties/{property_id}", "GET /pages/{page_id}/markdown"]);
    expect(out.requests.map((fact) => fact.impl)).toEqual(["createPage", "getPage", "movePage", "getPageProperty", "getPageMarkdown"]);
    expect(out.requests[1]).toMatchObject({ query: ["filter_properties"], body: [], paramsOpen: false, provenance: { verb: "literal", path: "literal", params: "literal" } });
    expect(out.requests[0]!.body).toContain("properties");
    expect(out.requests[3]).toMatchObject({ query: ["start_cursor", "page_size"], site: { line: 48 } });
  });

  it("reads stripe-cli's OperationSpec variables and ignores the nested parameter records", () => {
    const out = tablesOf("stripe-cli");
    expect(routes(out)).toEqual([
      "POST /v1/apple_pay/domains",
      "DELETE /v1/apple_pay/domains/{domain}",
      "GET /v1/apple_pay/domains/{domain}",
      "GET /v1/application_fees/{id}",
      "GET /v1/account",
      "POST /v1/accounts/{account}/unreject",
    ]);
    expect(out.requests[0]).toMatchObject({ impl: "V1ApplePayDomainsCreate.create", site: { file: "pkg/cmd/resources/specs_gen.go", line: 10 } });
  });

  it("reads a go-swagger ClientOperation as one row: its ID is the operationId and the impl", () => {
    const out = tablesOf("grafana");
    expect(out.requests).toHaveLength(1);
    expect(out.requests[0]).toMatchObject({ verb: "GET", pathTemplate: "/admin/settings", operationId: "adminGetSettings", impl: "adminGetSettings", provenance: { verb: "literal", path: "literal", operationId: "literal" }, via: [{ rule: "go-swagger-operation" }] });
  });

  it("reads an MCP tool table and leaves a tool that calls the SDK to delegation", () => {
    const out = tablesOf("mcp");
    expect(out.requests.every((fact) => fact.via[0]?.rule === "mcp-tool-table")).toBe(true);
    expect(routes(out)).toEqual(["GET /v1/customers", "GET /v1/customers/{id}", "POST /v1/customers", "DELETE /v1/customers/{id}", "GET /v1/invoices"]);
    expect(out.requests.map((fact) => fact.impl)).toEqual(["TOOLS.list_customers", "TOOLS.get_customer", "TOOLS.create_customer", "TOOLS.delete_customer", "TOOLS.list_invoices"]);
    expect(out.requests[4]!.query).toEqual(["status"]);
    expect(out.requests.some((fact) => fact.impl.includes("refund"))).toBe(false);
  });

  it("does not count a file with four rows, and counts it when a rule asks for four", () => {
    const out = tablesOf("four-rows");
    expect(out.requests).toEqual([]);
    expect(out.unread).toEqual([]);
    const four = TABLE_RULES.map((rule) => (rule.id === "record-method-path" ? { ...rule, minRows: 4 } : rule));
    expect(routes(tablesOf("four-rows", four))).toEqual(["GET /v1/users", "POST /v1/users", "GET /v1/users/{id}", "DELETE /v1/users/{id}"]);
  });

  it("runs a rule only on the files its patterns name", () => {
    const only = (files: string[]): TableRule[] => TABLE_RULES.map((rule) => (rule.id === "route-string" ? { ...rule, files } : rule));
    expect(tablesOf("octokit", only(["src/**/endpoints.ts"])).requests).toHaveLength(8);
    expect(tablesOf("octokit", only(["src/*.ts", "lib/**"])).requests).toEqual([]);
  });

  it("leaves request options handed to a call, and records whose verb is a variable, to the evaluator", () => {
    const out = tablesOf("call-sites");
    expect(out.requests).toEqual([]);
    // { method: args.method, url } log metadata is no table row: not a verb-unknown unread site either.
    expect(out.unread).toEqual([]);
  });

  it("reads a Python dict table, and lists the rows it cannot read as unread sites", () => {
    const out = tablesOf("python");
    expect(routes(out)).toEqual(["GET /v2/projects", "GET /v2/projects/{project_id}", "POST /v2/projects", "POST /v2/projects/{project_id}/archive", "DELETE /v2/projects/{project_id}"]);
    expect(out.requests[0]).toMatchObject({ impl: "ENDPOINTS.list_projects", operationId: "listProjects", language: "python" });
    expect(out.unread.map((site) => [site.impl, site.reason, site.callee])).toEqual([
      ["ENDPOINTS.search", "dynamic-path", "record-method-path"],
      ["ENDPOINTS.options", "verb-unknown", "record-method-path"],
    ]);
    expect(routes(out)).not.toContain("PUT /not/a/row");
  });

  it("names a row nothing names by its file stem and line", () => {
    const dir = mkdtempSync(join(tmpdir(), "read-tables-"));
    try {
      writeFileSync(join(dir, "routes.ts"), '// Synthetic.\nexport default [\n  "GET /notes",\n  "POST /notes",\n  "GET /notes/{id}",\n  "PATCH /notes/{id}",\n  "DELETE /notes/{id}",\n];\n');
      const out = readTables(listSourceFiles(dir).files);
      expect(out.requests.map((fact) => `${fact.impl} ${fact.verb} ${fact.pathTemplate}`)).toEqual(["routes:3 GET /notes", "routes:4 POST /notes", "routes:5 GET /notes/{id}", "routes:6 PATCH /notes/{id}", "routes:7 DELETE /notes/{id}"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("readTables: command names and small tables", () => {
  const methods = (output: ProducerOutput): Array<[string, string[]]> => {
    const byId = new Map(output.requests.map((fact) => [fact.id, `${fact.verb} ${fact.pathTemplate}`]));
    return (output.methods ?? []).map((method) => [method.callPath, method.requests.map((id) => byId.get(id) ?? id)]);
  };

  it("names ldcli's rows by the resource command they hang under: the CLI's own words, one MethodNode each", () => {
    const out = tablesOf("ldcli-tree");
    expect(methods(out)).toEqual([
      ["access-tokens delete", ["DELETE /api/v2/tokens/{id}"]],
      ["access-tokens get", ["GET /api/v2/tokens/{id}"]],
      ["access-tokens update", ["PATCH /api/v2/tokens/{id}"]],
      ["code-refs delete-branches", ["POST /api/v2/code-refs/repositories/{repo}/branch-delete-tasks"]],
      ["code-refs delete-repository", ["DELETE /api/v2/code-refs/repositories/{repo}"]],
    ]);
    expect(out.methods![0]).toMatchObject({ impl: "gen_AccessTokensResourceCmd.delete", params: [], unread: 0 });
  });

  it("follows stripe-cli's wiring from another file, and names no row that nothing hangs", () => {
    const out = tablesOf("stripe-cli-tree");
    expect(out.requests).toHaveLength(5);
    // v2 hangs under a function parameter: addV2ResourcesCmds(v2root, cfg) gives the body's rootCmd the "v2" command.
    expect(methods(out)).toEqual([
      ["billing meters create", ["POST /v1/billing/meters"]],
      ["charges retrieve", ["GET /v1/charges/{charge}"]],
      ["v2 core accounts list", ["GET /v2/core/accounts"]],
    ]);
    expect(out.methods!.some((method) => method.callPath === "create" || method.callPath === "delete")).toBe(false);
  });

  it("takes a whole command written as a list of words", () => {
    const out = tablesOf("amplitude");
    expect(out.requests.every((fact) => fact.via[0]?.rule === "record-method-path")).toBe(true);
    expect(methods(out).map(([callPath]) => callPath)).toEqual([
      "agent-analytics insights list",
      "agent-analytics insights get",
      "agent-analytics datasets create",
      "agent-analytics datasets update",
      "agent-analytics datasets remove-sessions",
    ]);
  });

  it("reads Notion descriptors in a file of three: the parameter lists make each one a row", () => {
    const out = tablesOf("notion-small");
    expect(routes(out)).toEqual(["POST /oauth/token", "POST /oauth/revoke", "POST /oauth/introspect"]);
    expect(out.requests.every((fact) => fact.via[0]?.rule === "request-descriptor")).toBe(true);
    expect(out.requests[1]).toMatchObject({ impl: "oauthRevoke", body: ["token"], query: [], paramsOpen: false });
    expect(out.methods).toBeUndefined();
  });

  it("reads Stainless MCP metadata one tool per file, named by the file's tool, and the code-mode method list unnamed", () => {
    const out = tablesOf("stainless-mcp");
    expect(out.requests.every((fact) => fact.via[0]?.rule === "stainless-mcp-metadata")).toBe(true);
    const tools = out.requests.filter((fact) => fact.site.file.includes("/tools/"));
    expect(tools.map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl} ${fact.operationId}`)).toEqual([
      "POST /api/counterparties create_counterparties createCounterparty",
      "GET /api/counterparties/{id} retrieve_counterparties getCounterparty",
    ]);
    expect(methods(out)).toEqual([
      ["create_counterparties", ["POST /api/counterparties"]],
      ["retrieve_counterparties", ["GET /api/counterparties/{id}"]],
    ]);
    const listed = out.requests.filter((fact) => fact.site.file.endsWith("methods.ts"));
    expect(listed.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /api/ping", "GET /api/connections", "POST /api/counterparties/{id}/collect_account", "GET /api/counterparties"]);
  });

  it("reads Python Route(method=..., path=...) calls and (verb, path) pairs, never a call's arguments or two pairs alone", () => {
    const out = tablesOf("python-routes");
    expect(out.requests.filter((fact) => fact.via[0]?.rule === "route-call").map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`)).toEqual([
      "GET /v1/projects ROUTES.list_projects",
      "POST /v1/projects ROUTES.create_project",
      "GET /v1/projects/{project_id} ROUTES.get_project",
      "PATCH /v1/projects/{project_id} ROUTES.update_project",
      "DELETE /v1/projects/{project_id} ROUTES.delete_project",
    ]);
    expect(out.requests.filter((fact) => fact.via[0]?.rule === "route-tuple").map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl}`)).toEqual([
      "GET /v1/members ENDPOINTS.list_members",
      "POST /v1/members ENDPOINTS.invite_member",
      "GET /v1/members/{member_id} ENDPOINTS.get_member",
      "DELETE /v1/members/{member_id} ENDPOINTS.remove_member",
      "GET /v1/roles ENDPOINTS.list_roles",
    ]);
    expect(routes(out)).not.toContain("GET /v1/health");
    expect(routes(out)).not.toContain("GET /not/a/row");
    expect(routes(out)).not.toContain("GET /v0/ping");
  });

  it("gives no MethodNode for a table whose rows name no command", () => {
    for (const name of ["octokit", "notion", "grafana", "python", "four-rows"]) expect(tablesOf(name).methods).toBeUndefined();
  });
});

describe("lexSource", () => {
  it("blanks comments and string bodies at the same offsets and keeps holes in the values", () => {
    const text = 'const a = `/v1/${id}/x`; // "no"\nconst b = "c{d}";\n';
    const lexed = lexSource(text, "ts");
    expect(lexed.code).toHaveLength(text.length);
    expect(lexed.code).not.toContain("no");
    expect(lexed.literals.map((literal) => [literal.text, literal.line])).toEqual([["/v1/{id}/x", 1], ["c{d}", 2]]);
    expect(lexSource("x := `raw\\n{y}`\n", "go").literals[0]!.text).toBe("raw\\n{y}");
    expect(lexSource('f"/a/{b.c}" # "z"\n', "python").literals.map((literal) => literal.text)).toEqual(["/a/{c}"]);
  });
});
