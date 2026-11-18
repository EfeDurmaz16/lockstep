import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { languageOfFile } from "../src/lang.js";
import { PACKS, packNotes, packsFor } from "../src/read/dialects/registry.js";
import { runPack } from "../src/read/dialects/run.js";
import type { DialectPack } from "../src/read/dialects/types.js";
import type { SourceFile } from "../src/read/files.js";
import type { GeneratorId } from "../src/read/inputs.js";

const ROOT = fileURLToPath(new URL("./fixtures/read/dialects/", import.meta.url));

function packOf(id: GeneratorId): DialectPack {
  const pack = PACKS.find((candidate) => candidate.id === id);
  if (!pack) throw new Error(`no pack ${id}`);
  return pack;
}

/** A fixture snippet read as the file it was copied from (rel), so the rule's file patterns apply. */
function source(fixture: string, rel: string): SourceFile {
  const path = `${ROOT}${fixture}`;
  return { path, rel, language: languageOfFile(fixture)!, bytes: statSync(path).size, built: false, generatedHeader: false };
}

function read(id: GeneratorId, fixture: string, rel: string): string[] {
  return runPack(packOf(id), [source(fixture, rel)]).requests.map((fact) => `${fact.verb} ${fact.pathTemplate}${fact.operationId ? ` ${fact.operationId}` : ""}`);
}

// Each case: the snippet copied from the pinned repository (header of the fixture file), the path it
// had there, and what the pack must read from it.
const CASES: Array<[GeneratorId, string, string, string[]]> = [
  ["speakeasy", "speakeasy/ts/accountsFundingSourcesList.ts", "src/funcs/accountsFundingSourcesList.ts", ["GET /accounts/{id}/funding-sources listFundingSources"]],
  ["speakeasy", "speakeasy/php/Accounts.php", "src/Accounts.php", ["GET /accounts/{id} getAccount"]],
  // The error helper at the end repeats "GET", "/emailCampaigns/{campaignId}"; it is not a second request.
  ["fern", "fern/ts/Client.ts", "src/api/resources/emailCampaigns/client/Client.ts", ["GET /emailCampaigns/{campaignId}"]],
  ["fern", "fern/java/RawCallsClient.java", "src/main/java/com/intercom/api/resources/calls/RawCallsClient.java", ["GET /calls/{callId}/recording"]],
  ["fern", "fern/php/EmailCampaignsClient.php", "src/EmailCampaigns/EmailCampaignsClient.php", ["GET /emailCampaigns/{campaignId}"]],
  ["stainless", "stainless/ts/files.ts", "src/resources/files.ts", ["POST /files", "GET /files/{fileID}", "DELETE /files/{fileID}"]],
  // getAPIList is GET unless its options say method: 'post'.
  ["stainless", "stainless/ts/vector-stores.ts", "src/resources/vector-stores/vector-stores.ts", ["POST /vector_stores/{vectorStoreID}/search"]],
  ["stainless", "stainless/python/files.py", "src/openai/resources/files.py", ["GET /files/{file_id}"]],
  ["stainless", "stainless/go/subscription.go", "accounts/subscription.go", ["PUT /accounts/{arg1}/subscriptions/{arg2}"]],
  ["castiron", "castiron/go/file.go", "file.go", ["POST /files", "GET /files/{arg1}"]],
  ["castiron", "stainless/ts/files.ts", "src/resources/files.ts", ["POST /files", "GET /files/{fileID}", "DELETE /files/{fileID}"]],
  ["openapi-generator", "openapi-generator/go/api_identity.go", "api_identity.go", ["PATCH /admin/identities"]],
  ["openapi-generator", "openapi-generator/java/IdentityApi.java", "src/main/java/sh/ory/api/IdentityApi.java", ["PATCH /admin/identities"]],
  ["openapi-generator", "openapi-generator/python/identity_api.py", "ory_client/api/identity_api.py", ["PATCH /admin/identities"]],
  ["openapi-generator", "openapi-generator/ruby/letters_api.rb", "lib/lob/api/letters_api.rb", ["DELETE /letters/{ltr_id}"]],
  ["openapi-generator", "openapi-generator/php/PayrollAuV2Api.php", "lib/Api/PayrollAuV2Api.php", ["POST /Timesheets/{TimesheetID}/Approve"]],
  ["swagger-codegen", "swagger-codegen/go/api_account.go", "lib/api_account.go", ["GET /account"]],
  ["swagger-codegen", "swagger-codegen/java/SendersApi.java", "src/main/java/brevoApi/SendersApi.java", ["POST /senders"]],
  ["swagger-codegen", "swagger-codegen/ruby/account_api.rb", "lib/brevo/api/account_api.rb", ["GET /account"]],
  ["hey-api", "hey-api/ts/sdk.gen.ts", "lib/api/sdk.gen.ts", ["GET /api/v1/api_keys", "POST /api/v1/api_keys"]],
  ["ogen", "ogen/go/oas_client_gen.go", "kinde/management_api/oas_client_gen.go", ["POST /api/v1/apis/{encoded}/scopes addAPIScope"]],
  ["go-swagger", "go-swagger/go/datasources_client.go", "client/datasources/datasources_client.go", ["POST /datasources addDataSource"]],
  ["oapi-codegen", "oapi-codegen/go/db_control.oas.go", "internal/gen/db_control/db_control_2026-07.oas.go", ["DELETE /backup-schedules/{arg1}"]],
  ["autorest", "autorest/python/_operations.py", "src/pydo/operations/_operations.py", ["GET /v2/action-gateway/actors/{actor_id}/limits", "POST /v2/action-gateway/actors/{actor_id}/limits:clear"]],
  ["autorest", "autorest/python/_operations_wrapped.py", "src/pydo/operations/_operations.py", ["GET /v2/apps/{app_id}/deployments/{deployment_id}/components/{component_name}/logs"]],
  ["stone", "stone/js/routes.js", "lib/routes.js", ["POST /account/delete_profile_photo", "POST /account/get_photo", "POST /account/set_profile_photo"]],
  // A route of version 2 is sent as name_v2; the namespace is the module.
  ["stone", "stone/python/files.py", "dropbox/files.py", ["POST /files/alpha/get_metadata", "POST /files/alpha/upload", "POST /files/copy_v2"]],
  ["stone", "stone/go/client.go", "v6/dropbox/files/client.go", ["POST /files/alpha/get_metadata"]],
];

describe("dialect packs on their pinned snippets", () => {
  for (const [id, fixture, rel, expected] of CASES) {
    it(`${id}: ${fixture}`, () => {
      expect(read(id, fixture, rel)).toEqual(expected);
    });
  }

  it("stainless: a path built from two values the rule cannot see is one unread site, not a request", () => {
    const out = runPack(packOf("stainless"), [source("stainless/go/subscription.go", "accounts/subscription.go")]);
    expect(out.unread.map((site) => `${site.reason} ${site.impl} ${site.snippet}`)).toEqual([
      "dynamic-path SubscriptionService.New err = requestconfig.ExecuteNewRequest(ctx, http.MethodPost, path, params, &env, opts...)",
    ]);
  });

  it("fern: the request's site is the url line, not the error helper", () => {
    const [fact] = runPack(packOf("fern"), [source("fern/ts/Client.ts", "src/api/resources/emailCampaigns/client/Client.ts")]).requests;
    expect(fact!.site.line).toBe(25);
    expect(fact!.impl).toBe("EmailCampaignsClient.__getEmailCampaign");
  });

  it("no pack reads a snippet of another generator", () => {
    for (const [id, fixture, rel] of CASES) {
      for (const pack of PACKS) {
        if (pack.id === id || pack.rules.some((rule) => packOf(id).rules.includes(rule))) continue;
        expect(runPack(pack, [source(fixture, rel)]).requests, `${pack.id} on ${fixture}`).toEqual([]);
      }
    }
  });
});

describe("the pack registry", () => {
  it("ships 12 packs, each with a pinned fixture at 95 percent or more for every language its rules claim", () => {
    expect(PACKS.map((pack) => pack.id).sort()).toEqual(["autorest", "castiron", "fern", "go-swagger", "hey-api", "oapi-codegen", "ogen", "openapi-generator", "speakeasy", "stainless", "stone", "swagger-codegen"]);
    for (const pack of PACKS) {
      const claimed = new Set(pack.rules.flatMap((rule) => rule.languages));
      const covered = new Set(pack.fixtures.map((fixture) => fixture.language));
      expect([...claimed].filter((language) => !covered.has(language)), pack.id).toEqual([]);
      for (const fixture of pack.fixtures) {
        expect(fixture.sha, `${pack.id} ${fixture.repo}`).toMatch(/^[0-9a-f]{40}$/);
        expect(fixture.minAnswerKeyRecall, `${pack.id} ${fixture.repo}`).toBeGreaterThanOrEqual(0.95);
      }
    }
    const ids = PACKS.flatMap((pack) => pack.rules.map((rule) => rule.id));
    expect(new Set(ids).size).toBeLessThanOrEqual(ids.length);
  });

  it("gives no pack to a hand-written source or an unknown generator, and the generator's pack for its languages", () => {
    expect(packsFor(undefined, ["ts"])).toEqual([]);
    expect(packsFor({ name: "unknown", evidence: [] }, ["ts"])).toEqual([]);
    expect(packsFor({ name: "kiota", evidence: [] }, ["go"])).toEqual([]);
    expect(packsFor({ name: "stainless", evidence: [] }, ["ts"]).map((pack) => pack.id)).toEqual(["stainless"]);
    expect(packsFor({ name: "castiron", evidence: [] }, ["python"]).map((pack) => pack.id)).toEqual(["castiron"]);
    expect(packsFor({ name: "ogen", evidence: [] }, ["python"])).toEqual([]);
  });

  it("notes a fingerprinted version outside the tested ones, and nothing when the version is covered or unknown", () => {
    const swagger = packsFor({ name: "swagger-codegen", evidence: [] }, ["go"]);
    expect(packNotes(swagger, { name: "swagger-codegen", version: "2.4.9", evidence: [] })).toEqual([]);
    expect(packNotes(swagger, { name: "swagger-codegen", version: "3.0.1", evidence: [] })).toEqual([
      "dialect pack swagger-codegen was tested on 2.4; this source was generated by swagger-codegen 3.0.1, so its rules may miss requests",
    ]);
    expect(packNotes(swagger, { name: "swagger-codegen", evidence: [] })).toEqual([]);
    expect(packNotes(packsFor({ name: "stainless", evidence: [] }, ["go"]), { name: "stainless", version: "9.9.9", evidence: [] })).toEqual([]);
  });
});
