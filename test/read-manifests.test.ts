import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { localRepoView } from "../src/org/repo-view.js";
import { detectGenerator, type GeneratorFingerprint } from "../src/read/dialects/fingerprint.js";
import { MANIFEST_READERS, readManifests } from "../src/read/manifests/index.js";
import { versionHeaderReader } from "../src/read/manifests/version-header.js";
import { ORG_FIXTURES } from "./fixtures/org/scripts.js";

// Every fixture under test/fixtures/org/manifests is a trimmed copy of a public file read on 2026-11-18 (named in each
// reader's header comment), except the small JSON spec and the broken lock, which are hand-written.
const tree = (name: string) => localRepoView(join(ORG_FIXTURES, "manifests", name));
const none: GeneratorFingerprint = { generator: "none", confidence: "none", markers: [], also: [] };
const openapiGenerator: GeneratorFingerprint = { generator: "openapi-generator", confidence: "certain", markers: [], also: [] };
const scratch = mkdtempSync(join(tmpdir(), "lockstep-read-manifests-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("answer-key readers", () => {
  it("reads .stats.yml: count, hash and URL with their lines", async () => {
    const { manifests, failed } = await readManifests(tree("stainless"), none);
    expect(failed).toEqual([]);
    const stats = manifests.find((manifest) => manifest.kind === "stats")!;
    expect(stats).toMatchObject({
      file: ".stats.yml",
      endpointCount: 179,
      specHash: "9f2c1e7d6b5a4c3d2e1f0a9b8c7d6e5f",
      specUrl: "https://storage.googleapis.com/stainless-sdk-openapi-specs/togetherai%2Ftogetherai-0123abcd.yml",
      at: { endpointCount: 1, specUrl: 2, specHash: 3 },
    });
    const castiron = (await readManifests(tree("castiron"), none)).manifests[0]!;
    expect(castiron).toMatchObject({ kind: "stats", file: ".castiron.stats.yml", specHash: "1bc08cc269ec26911a9544683aaef11d", at: { specHash: 3 } });
    expect(castiron.endpointCount).toBeUndefined();
  });

  it("reads api.md route lines: verb, path, method and line", async () => {
    const apimd = (await readManifests(tree("stainless"), none)).manifests.find((manifest) => manifest.kind === "apimd")!;
    expect(apimd.operations).toHaveLength(8);
    expect(apimd.operations![0]).toEqual({ verb: "POST", path: "/decisions", operationId: "decisions.create", line: 47 });
    expect(apimd.operations![3]).toEqual({ verb: "GET", path: "/chat/completions/{completion_id}", operationId: "chat.completions.retrieve", line: 118 });
    expect(apimd.link).toBe("api.md");
  });

  it("reads gen.lock and a single-target workflow.lock", async () => {
    const { manifests } = await readManifests(tree("speakeasy"), none);
    expect(manifests.find((manifest) => manifest.file.endsWith("gen.lock"))).toMatchObject({
      kind: "gen-lock",
      specHash: "2076c6c8658fb7e7290053c41ef07b03",
      specVersion: "1.0.0",
      generatorVersion: "1.796.4",
      at: { specHash: 4, specVersion: 5, generatorVersion: 6 },
    });
    expect(manifests.find((manifest) => manifest.file.endsWith("workflow.lock"))).toMatchObject({
      specHash: "sha256:36a8b6581aacc9133bd49339da1d2410a9fa8ee2d3c51a5ec91dc12550cb4221",
      at: { specHash: 13, generatorVersion: 1 },
    });
    // Three targets (an Azure, a GCP and the main build): no single source digest is the SDK's.
    const two = (await readManifests(tree("speakeasy-two-targets"), none)).manifests[0]!;
    expect(two.specHash).toBeUndefined();
    expect(two.generatorVersion).toBe("1.796.4");
  });

  it("reads .codegen.json and kiota-lock.json", async () => {
    expect((await readManifests(tree("box"), none)).manifests).toEqual([
      { kind: "gen-lock", file: ".codegen.json", link: ".codegen.json", specHash: "ae77fe0", generatorVersion: "cc4f3ee", at: { specHash: 1, generatorVersion: 1 } },
    ]);
    expect((await readManifests(tree("kiota"), none)).manifests[0]).toMatchObject({
      file: "src/dots/kiota-lock.json",
      specHash: expect.stringMatching(/^6F856B34/),
      specUrl: "../../DigitalOcean-public.v2.yaml",
      generatorVersion: "1.31.1",
      at: { specHash: 2, specUrl: 3, generatorVersion: 5 },
    });
  });

  it("records a reader that throws as a failure, never as a manifest", async () => {
    const result = await readManifests(tree("broken"), none);
    expect(result.manifests).toEqual([]);
    expect(result.failed).toEqual([{ kind: "gen-lock", path: ".codegen.json", error: ".codegen.json is not valid JSON" }]);
  });

  it("reads a README endpoint table and its API version line", async () => {
    const readme = (await readManifests(tree("readme-table"), none)).manifests[0]!;
    expect(readme).toMatchObject({ kind: "readme-table", specVersion: "v1.22.94", at: { specVersion: 6, operations: 16 } });
    expect(readme.operations).toEqual([
      { verb: "POST", path: "/v2alpha1/admin/importedApiKeys:batchCreate", operationId: "ApiKeysApi.admin_batch_create_imported_api_keys", line: 16 },
      { verb: "POST", path: "/v2alpha1/admin/apiKeys:batchVerify", operationId: "ApiKeysApi.admin_batch_verify_api_keys", line: 17 },
      { verb: "GET", path: "/admin/courier/messages/{id}", operationId: "CourierApi.get_courier_message", line: 18 },
      { verb: "GET", path: "/admin/courier/messages", operationId: "CourierApi.list_courier_messages", line: 19 },
    ]);
  });

  it("reads both forms of Fern's reference.md, and the generator version", async () => {
    const ruby = await readManifests(tree("fern-ruby"), none);
    const reference = ruby.manifests.find((manifest) => manifest.file === "reference.md")!;
    expect(reference.operations).toEqual([
      { verb: "GET", path: "/v1/history", operationId: "history.list", line: 5 },
      { verb: "GET", path: "/v1/history/{history_item_id}", operationId: "history.get", line: 23 },
      { verb: "DELETE", path: "/v1/history/{history_item_id}", operationId: "history.delete", line: 33 },
    ]);
    expect(reference.endpointCount).toBeUndefined();
    expect(ruby.manifests.find((manifest) => manifest.file === ".fern/metadata.json")).toMatchObject({ generatorVersion: "1.2.0", at: { generatorVersion: 4 } });
    // When detectGenerator already read the version from .fern/metadata.json, the file is not read a second time.
    const fern = await detectGenerator(tree("fern-ruby"));
    expect(fern).toMatchObject({ generator: "fern", version: "1.2.0" });
    expect((await readManifests(tree("fern-ruby"), fern)).manifests.map((manifest) => manifest.file)).toEqual(["reference.md"]);
    const python = (await readManifests(tree("fern-python"), none)).manifests[0]!;
    expect(python.operations?.map((operation) => [operation.operationId, operation.verb, operation.line])).toEqual([
      ["history.list", "", 3],
      ["history.get", "", 5],
      ["history.delete", "", 7],
      ["history.get_audio", "", 9],
    ]);
  });

  it("reads version headers: the spec version, the API version when it is dated or numbered, and the title as scope", async () => {
    // The fingerprint reads .openapi-generator/VERSION, so the reader does not read it again; four files are left.
    const generator = await detectGenerator(tree("version-header"));
    expect(generator).toMatchObject({ generator: "openapi-generator", confidence: "certain", version: "7.7.0" });
    const { manifests } = await readManifests(tree("version-header"), generator);
    const byFile = new Map(manifests.map((manifest) => [manifest.file, manifest]));
    expect([...byFile.keys()].sort()).toEqual(["API_VERSION", "lib/plaid/configuration.rb", "src/checkout/api_payments.go", "src/main/java/org/openapitools/db_control/client/ApiClient.java"]);
    // Without a fingerprint version, the reader reads the generator version file itself.
    expect(versionHeaderReader.applies(openapiGenerator, await tree("version-header").list())).toContain(".openapi-generator/VERSION");
    expect(await versionHeaderReader.read(tree("version-header"), ".openapi-generator/VERSION")).toMatchObject({ generatorVersion: "7.7.0", at: { generatorVersion: 1 } });
    expect(byFile.get("API_VERSION")).toMatchObject({ specVersion: "2026-07", apiVersion: "2026-07", at: { specVersion: 1 } });
    expect(byFile.get("src/main/java/org/openapitools/db_control/client/ApiClient.java")).toMatchObject({
      specVersion: "2025-10",
      apiVersion: "2025-10",
      scope: "Pinecone Control Plane API",
      at: { specVersion: 5, apiVersion: 5 },
    });
    const plaid = byFile.get("lib/plaid/configuration.rb")!;
    expect(plaid).toMatchObject({ specVersion: "2020-09-14_1.778.0", scope: "The Plaid API", at: { specVersion: 10 } });
    expect(plaid.apiVersion).toBeUndefined();
    expect(byFile.get("src/checkout/api_payments.go")).toMatchObject({ specVersion: "71", apiVersion: "71", scope: "Adyen Checkout API", at: { specVersion: 4 } });
  });

  it("reads a 5 MiB embedded spec without parseOpenApi, with lines, and skips specs under examples", async () => {
    const dir = join(scratch, "big");
    mkdirSync(dir, { recursive: true });
    const parts = ["openapi: 3.0.0", "info:", "  title: Big API", "  version: '2026-11-01'", "paths:"];
    let count = 0;
    let size = 0;
    while (size < 5 * 1024 * 1024) {
      const item = [`  /things${count}/{id}:`, "    get:", `      operationId: getThing${count}`, "      description: |", "        get:", "        a block scalar whose lines look like keys", "    delete:", "      responses:", "        '204':", "          description: gone"];
      parts.push(...item);
      size += item.join("\n").length + 1;
      count += 1;
    }
    writeFileSync(join(dir, "openapi.yaml"), `${parts.join("\n")}\n`);
    const started = performance.now();
    const before = process.memoryUsage().heapUsed;
    const spec = (await readManifests(localRepoView(dir), none)).manifests[0]!;
    const ms = performance.now() - started;
    expect(spec).toMatchObject({ kind: "embedded-spec", file: "openapi.yaml", specVersion: "2026-11-01", scope: "Big API", at: { specVersion: 4, operations: 7 } });
    expect(spec.operations).toHaveLength(count * 2);
    expect(spec.operations![1]).toEqual({ verb: "DELETE", path: "/things0/{id}", line: 12 });
    expect(spec.operations!.at(-1)!.path).toBe(`/things${count - 1}/{id}`);
    // yaml.parse took 1.9 s and 460 MB on this size; the line reader stays far under both.
    expect(ms).toBeLessThan(1500);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(200 * 1024 * 1024);

    const json = await readManifests(tree("embedded"), none);
    expect(json.manifests).toEqual([
      {
        kind: "embedded-spec",
        file: "openapi.json",
        link: "openapi.json",
        operations: [
          { verb: "GET", path: "/forms", line: 8 },
          { verb: "POST", path: "/forms", line: 8 },
          { verb: "GET", path: "/forms/{id}", line: 12 },
        ],
        specVersion: "2.4.0",
        scope: "Acme API",
        at: { operations: 8, specVersion: 5 },
      },
    ]);
  });

  it("reads at most 8 files per repository", async () => {
    const dir = join(scratch, "many");
    for (let i = 0; i < 12; i += 1) {
      mkdirSync(join(dir, `pkg${i}`), { recursive: true });
      writeFileSync(join(dir, `pkg${i}`, "API_VERSION"), "2026-01\n");
      writeFileSync(join(dir, `pkg${i}`, ".stats.yml"), "configured_endpoints: 3\n");
    }
    const view = localRepoView(dir);
    const reads: string[] = [];
    const counted = { ...view, read: async (path: string, options?: { maxBytes?: number }) => (reads.push(path), view.read(path, options)) };
    const { manifests } = await readManifests(counted, none);
    expect(reads).toHaveLength(8);
    expect(manifests.filter((manifest) => manifest.kind === "stats")).toHaveLength(4);
    expect(manifests.filter((manifest) => manifest.kind === "version-header")).toHaveLength(4);
  });

  it("lists every reader of the design's table", () => {
    expect(MANIFEST_READERS.map((reader) => reader.kind)).toEqual(["stats", "gen-lock", "fern-reference", "apimd", "embedded-spec", "readme-table", "version-header"]);
  });
});

// openai/openai-go writes its longest paths as YAML explicit keys ("? /organization/...", then ": get:"). The line
// reader skipped them, and the gap fact said 19 operations where the file lists 22 (hand check, 2026-11-22).
describe("embedded spec: YAML explicit keys", () => {
  it("reads a path written as an explicit key, with the method on the value line and the ones under it", async () => {
    const dir = join(scratch, "explicit");
    mkdirSync(dir, { recursive: true });
    const lines = [
      "openapi: 3.1.0",
      "info:",
      "  title: Acme",
      "  version: 2.3.0",
      "paths:",
      "  /organization/projects:",
      "    get:",
      "      operationId: listProjects",
      "  ? /organization/workload_identity_providers/{provider_id}/federation_rules/{rule_id}",
      "  : get:",
      "      operationId: getRule",
      "    post:",
      "      operationId: updateRule",
      "    delete:",
      "      operationId: deleteRule",
      "  /organization/users:",
      "    get:",
      "      operationId: listUsers",
    ];
    writeFileSync(join(dir, "openapi.yml"), `${lines.join("\n")}\n`);
    const spec = (await readManifests(localRepoView(dir), none)).manifests[0]!;
    expect(spec.operations).toEqual([
      { verb: "GET", path: "/organization/projects", line: 7 },
      { verb: "GET", path: "/organization/workload_identity_providers/{provider_id}/federation_rules/{rule_id}", line: 10 },
      { verb: "POST", path: "/organization/workload_identity_providers/{provider_id}/federation_rules/{rule_id}", line: 12 },
      { verb: "DELETE", path: "/organization/workload_identity_providers/{provider_id}/federation_rules/{rule_id}", line: 14 },
      { verb: "GET", path: "/organization/users", line: 17 },
    ]);
  });
});
