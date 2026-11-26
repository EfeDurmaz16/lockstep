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
  // core.fetcher<core.BinaryResponse>({ ... }): a type argument between the name and the call.
  ["fern", "fern/ts/InboundParsingClient.ts", "src/api/resources/inboundParsing/client/Client.ts", ["GET /inbound/attachments/{downloadToken}"]],
  ["fern", "fern/go/raw_client.go", "connections/client/raw_client.go", ["GET /api/connection_types/{arg1}"]],
  // The generator before 1.0 wrote core.EncodeURL on one line.
  ["fern", "fern/go/deployments_client.go", "deployments/client.go", ["GET /v1/deployments/{arg1}"]],
  ["fern", "fern/python/raw_client.py", "src/vellum/client/resources/uploaded_files/raw_client.py", ["GET /v1/uploaded-files/{id}"]],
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
  // HashiCorp's template: the verb is an argument of the send helper.
  ["openapi-generator", "openapi-generator/go/vault_api_auth.go", "api_auth.go", ["DELETE /v1/auth/{alicloud_mount_path}/role/{role}"]],
  ["openapi-generator", "openapi-generator/ts/api.ts", "api.ts", ["DELETE /api/v2/tokens/{id}"]],
  ["openapi-generator", "openapi-generator/java/IdentityApi.java", "src/main/java/sh/ory/api/IdentityApi.java", ["PATCH /admin/identities"]],
  // Read at the public method that sends; the _serialize helper alone is not a request.
  ["openapi-generator", "openapi-generator/python/identity_api.py", "ory_client/api/identity_api.py", ["PATCH /admin/identities"]],
  ["openapi-generator", "openapi-generator/python/addresses_api.py", "lob_python/api/addresses_api.py", ["POST /addresses create", "DELETE /addresses/{adr_id} delete"]],
  ["openapi-generator", "openapi-generator/ruby/letters_api.rb", "lib/lob/api/letters_api.rb", ["DELETE /letters/{ltr_id}"]],
  ["openapi-generator", "openapi-generator/php/PayrollAuV2Api.php", "lib/Api/PayrollAuV2Api.php", ["POST /Timesheets/{TimesheetID}/Approve"]],
  ["swagger-codegen", "swagger-codegen/go/api_account.go", "lib/api_account.go", ["GET /account"]],
  ["swagger-codegen", "swagger-codegen/java/SendersApi.java", "src/main/java/brevoApi/SendersApi.java", ["POST /senders"]],
  ["swagger-codegen", "swagger-codegen/ruby/account_api.rb", "lib/brevo/api/account_api.rb", ["GET /account"]],
  ["kiota", "kiota/go/audit_trail_request_builder.go", "v2/api/organization/audit_trail_request_builder.go", ["GET /organization/audit-trail"]],
  ["hey-api", "hey-api/ts/sdk.gen.ts", "lib/api/sdk.gen.ts", ["GET /api/v1/api_keys", "POST /api/v1/api_keys"]],
  ["ogen", "ogen/go/oas_client_gen.go", "kinde/management_api/oas_client_gen.go", ["POST /api/v1/apis/{encoded}/scopes addAPIScope"]],
  ["go-swagger", "go-swagger/go/datasources_client.go", "client/datasources/datasources_client.go", ["POST /datasources addDataSource"]],
  ["oapi-codegen", "oapi-codegen/go/db_control.oas.go", "internal/gen/db_control/db_control_2026-07.oas.go", ["DELETE /backup-schedules/{arg1}"]],
  ["autorest", "autorest/python/_operations.py", "src/pydo/operations/_operations.py", ["GET /v2/action-gateway/actors/{actor_id}/limits", "POST /v2/action-gateway/actors/{actor_id}/limits:clear"]],
  ["autorest", "autorest/python/_operations_wrapped.py", "src/pydo/operations/_operations.py", ["GET /v2/apps/{app_id}/deployments/{deployment_id}/components/{component_name}/logs"]],
  // The transports send every route under /2.
  ["stone", "stone/js/routes.js", "lib/routes.js", ["POST /2/account/delete_profile_photo", "POST /2/account/get_photo", "POST /2/account/set_profile_photo"]],
  // A route of version 2 is sent as name_v2; the namespace is the module.
  ["stone", "stone/python/files.py", "dropbox/files.py", ["POST /2/files/alpha/get_metadata", "POST /2/files/alpha/upload", "POST /2/files/copy_v2"]],
  ["stone", "stone/go/client.go", "v6/dropbox/files/client.go", ["POST /2/files/alpha/get_metadata"]],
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

  it("openapi-generator python: the fact is the public method's, sited at its call_api, with the helper in via", () => {
    const [fact, ...rest] = runPack(packOf("openapi-generator"), [source("openapi-generator/python/identity_api.py", "ory_client/api/identity_api.py")]).requests;
    expect(rest).toEqual([]);
    expect(fact).toMatchObject({ impl: "IdentityApi.batch_patch_identities", site: { line: 16 } });
    expect(fact!.via.map((step) => `${step.symbol}@${step.at.line}`)).toEqual(["IdentityApi.batch_patch_identities@16", "IdentityApi._batch_patch_identities_serialize@40"]);
    const lob = runPack(packOf("openapi-generator"), [source("openapi-generator/python/addresses_api.py", "lob_python/api/addresses_api.py")]).requests;
    expect(lob.map((item) => item.impl)).toEqual(["AddressesApi.create", "AddressesApi.delete"]);
  });

  it("kiota: the fact is the public method's, sited at RequestAdapter.Send, with the path from the builder's URL template", () => {
    const [fact] = runPack(packOf("kiota"), [source("kiota/go/audit_trail_request_builder.go", "v2/api/organization/audit_trail_request_builder.go")]).requests;
    expect(fact).toMatchObject({ impl: "AuditTrailRequestBuilder.Get", site: { line: 24 } });
    expect(fact!.via.map((step) => step.symbol)).toEqual(["AuditTrailRequestBuilder.Get", "AuditTrailRequestBuilder.ToGetRequestInformation"]);
  });

  it("speakeasy ts: the site is the _createRequest call", () => {
    const [fact] = runPack(packOf("speakeasy"), [source("speakeasy/ts/accountsFundingSourcesList.ts", "src/funcs/accountsFundingSourcesList.ts")]).requests;
    expect(fact!.site.line).toBe(48);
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

// Snippets of hand-written SDKs (header of each file), each also placed where the packs' file patterns
// look, so only the rules' require patterns keep them out (design 8.2, S2 specificity).
const HANDWRITTEN: Array<[string, string[]]> = [
  ["handwritten/resend-emails.ts", ["src/emails/emails.ts", "src/funcs/emails.ts", "src/resources/emails.ts", "lib/api/sdk.gen.ts", "api.ts"]],
  ["handwritten/postmark-server-client.ts", ["src/client/ServerClient.ts", "src/funcs/ServerClient.ts", "src/resources/ServerClient.ts"]],
  ["handwritten/resend_emails.py", ["resend/emails/_emails.py", "src/resend/resources/emails.py", "dropbox/files.py", "resend/api/emails_api.py"]],
  ["handwritten/stripe_customer_service.py", ["stripe/_customer_service.py", "src/stripe/resources/customers.py", "stripe/api/customer_api.py"]],
  ["handwritten/resend_emails.go", ["emails.go", "emails_request_builder.go", "oas_client_gen.go", "client/emails/raw_client.go"]],
];

describe("dialect packs on hand-written SDKs", () => {
  for (const [fixture, rels] of HANDWRITTEN) {
    it(`no pack reads ${fixture}, wherever the file sits`, () => {
      for (const rel of rels) {
        for (const pack of PACKS) {
          const out = runPack(pack, [source(fixture, rel)]);
          expect(out.requests, `${pack.id} on ${rel}`).toEqual([]);
          expect(out.unread, `${pack.id} on ${rel}`).toEqual([]);
        }
      }
    });
  }
});

describe("the pack registry", () => {
  it("ships 13 packs, each with a pinned fixture at 95 percent or more for every language its rules claim", () => {
    expect(PACKS.map((pack) => pack.id).sort()).toEqual(["autorest", "castiron", "fern", "go-swagger", "hey-api", "kiota", "oapi-codegen", "ogen", "openapi-generator", "speakeasy", "stainless", "stone", "swagger-codegen"]);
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
    expect(packsFor({ name: "kiota", evidence: [] }, ["go"]).map((pack) => pack.id)).toEqual(["kiota"]);
    expect(packsFor({ name: "kiota", evidence: [] }, ["python"])).toEqual([]);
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
