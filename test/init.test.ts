import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatInit, initProject } from "../src/init.js";

function assertKitYaml(yaml: string): void {
  expect(yaml).not.toContain("example-sdk");
  expect(yaml).not.toContain("CustomerClient");
  expect(yaml).not.toContain("clients:");
  expect(yaml).not.toContain("kind: published");
}

describe("lockstep init", () => {
  it("writes yaml, adapters, stub spec, and a scenario file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-"));
    const result = initProject(join(dir, "lockstep.yaml"));
    expect(result.written.some((path) => path.endsWith("lockstep.yaml"))).toBe(true);
    expect(existsSync(join(dir, "adapters/python.py"))).toBe(true);
    expect(existsSync(join(dir, "adapters/typescript.ts"))).toBe(true);
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(true);
    expect(existsSync(join(dir, "scenarios/proposed.yaml"))).toBe(true);
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ./openapi.yaml");
    expect(yaml).toContain('name: "Customer API"');
    expect(yaml).toContain("baseUrl: \"https://sandbox.example.com\"");
    assertKitYaml(yaml);
    expect(readFileSync(join(dir, "adapters/typescript.ts"), "utf8")).not.toContain("CustomerClient");
    expect(readFileSync(join(dir, "adapters/python.py"), "utf8")).not.toContain("CustomerClient");
    expect(formatInit(result, dir)).toContain("Wire adapters/");
  });

  it("points api.spec at an existing openapi.json instead of writing a stub yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-json-"));
    writeFileSync(join(dir, "openapi.json"), JSON.stringify({ openapi: "3.1.0", info: { title: "Grain", version: "0" }, paths: {} }));
    const result = initProject(join(dir, "lockstep.yaml"));
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
    expect(result.skipped.some((path) => path.endsWith("openapi.yaml"))).toBe(true);
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ./openapi.json");
    expect(yaml).not.toContain("spec: ./openapi.yaml");
    expect(yaml).toContain('name: "Grain"');
    expect(yaml).not.toContain("Customer API");
    expect(yaml).not.toContain("sandbox.example.com");
    expect(yaml).not.toContain("8788");
    expect(yaml).not.toContain("baseUrl:");
    expect(yaml).not.toContain("tokenEnv:");
    expect(formatInit(result, dir)).not.toContain("LOCKSTEP_TOKEN");
    assertKitYaml(yaml);
  });

  it("uses an OpenAPI file in the parent directory instead of writing the Customer stub", () => {
    const parent = mkdtempSync(join(tmpdir(), "lockstep-init-parent-"));
    const dir = join(parent, "app");
    writeFileSync(join(parent, "openapi.json"), readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8"));
    const result = initProject(join(dir, "lockstep.yaml"));
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ../openapi.json");
    expect(yaml).toContain('name: "Grain Generated API Seed"');
    expect(yaml).not.toContain("Customer API");
    expect(yaml).not.toContain("tokenEnv:");
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
    expect(formatInit(result, dir)).not.toContain("LOCKSTEP_TOKEN");
  });

  it("keeps the token hint when the selected spec requires auth", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-auth-"));
    writeFileSync(
      join(dir, "openapi.json"),
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Private API", version: "1" },
        security: [{ bearer: [] }],
        components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
        paths: {},
      }),
    );
    const result = initProject(join(dir, "lockstep.yaml"));
    expect(readFileSync(join(dir, "lockstep.yaml"), "utf8")).toContain("tokenEnv: LOCKSTEP_TOKEN");
    expect(formatInit(result, dir)).toContain("LOCKSTEP_TOKEN");
  });

  it("fills name and server from a Grain-shaped spec and omits published clients", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-grain-"));
    writeFileSync(join(dir, "openapi.json"), readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8"));
    initProject(join(dir, "lockstep.yaml"));
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ./openapi.json");
    expect(yaml).toContain('name: "Grain Generated API Seed"');
    expect(yaml).not.toContain("Customer API");
    expect(yaml).not.toContain("baseUrl:");
    expect(yaml).not.toContain("8788");
    assertKitYaml(yaml);
  });

  it("sets baseUrl from servers[0].url when the spec names a host", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-server-"));
    writeFileSync(
      join(dir, "openapi.json"),
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Widgets", version: "1" },
        servers: [{ url: "https://api.widgets.test" }],
        paths: {},
      }),
    );
    initProject(join(dir, "lockstep.yaml"));
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain('name: "Widgets"');
    expect(yaml).toContain('baseUrl: "https://api.widgets.test"');
    expect(yaml).not.toContain("sandbox.example.com");
    assertKitYaml(yaml);
  });

  it("refuses to overwrite yaml without --force and keeps an existing spec", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-"));
    initProject(join(dir, "lockstep.yaml"));
    writeFileSync(join(dir, "openapi.yaml"), "openapi: 3.0.3\ninfo: { title: Mine, version: '1' }\npaths: {}\n");
    expect(() => initProject(join(dir, "lockstep.yaml"))).toThrow(/already exists/);
    const again = initProject(join(dir, "lockstep.yaml"), { force: true });
    expect(again.skipped.some((path) => path.endsWith("openapi.yaml"))).toBe(true);
    expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toContain("title: Mine");
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ./openapi.yaml");
    expect(yaml).toContain('name: "Mine"');
    expect(yaml).not.toContain("Customer API");
    expect(yaml).not.toContain("sandbox.example.com");
    assertKitYaml(yaml);
  });

  // cold-start.md B2: resend.yaml sat in the folder and init wrote the Customer stub over it.
  it("finds a spec in the folder by content, not by the name openapi.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-resend-"));
    copyFileSync(resolve("test/fixtures/formats/resend-trimmed.yaml"), join(dir, "resend.yaml"));
    const result = initProject(join(dir, "lockstep.yaml"));
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ./resend.yaml");
    expect(yaml).toContain('name: "Resend"');
    expect(yaml).toContain('baseUrl: "https://api.resend.com"');
    expect(yaml).not.toContain("stub: true");
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
    expect(result.stub).toBe(false);
    expect(formatInit(result, dir)).toContain('Found OpenAPI 3.1.2 spec: resend.yaml ("Resend", 4 operations)');
  });

  it("marks the placeholder as a stub and says it found nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-nospec-"));
    mkdirSync(join(dir, ".git"));
    const result = initProject(join(dir, "lockstep.yaml"));
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(result.stub).toBe(true);
    expect(yaml).toContain("stub: true");
    expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toContain("x-lockstep-stub: true");
    const text = formatInit(result, dir);
    expect(text).toContain("No OpenAPI, Swagger, or GraphQL spec found.");
    expect(text).toContain("refuse the placeholder (exit 2)");
    expect(text).toContain("lockstep check --allow-stub");
  });

  it("looks in the usual spec folders", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-specdir-"));
    mkdirSync(join(dir, "spec"));
    copyFileSync(resolve("test/fixtures/formats/resend-trimmed.yaml"), join(dir, "spec/public-api.yaml"));
    initProject(join(dir, "lockstep.yaml"));
    expect(readFileSync(join(dir, "lockstep.yaml"), "utf8")).toContain("spec: ./spec/public-api.yaml");
  });

  it("walks up to the git root, and no further", () => {
    const outer = mkdtempSync(join(tmpdir(), "lockstep-init-outer-"));
    // A spec above the repository belongs to some other project.
    copyFileSync(resolve("test/fixtures/formats/resend-trimmed.yaml"), join(outer, "openapi.yaml"));
    const repo = join(outer, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, "openapi"));
    writeFileSync(join(repo, "openapi/swagger.json"), JSON.stringify({ swagger: "2.0", info: { title: "Legacy", version: "1" }, host: "api.legacy.test", basePath: "/v2", schemes: ["https"], paths: { "/a": { get: { responses: { 200: { description: "ok" } } } } } }));
    const pkg = join(repo, "packages/sdk-check");
    mkdirSync(pkg, { recursive: true });
    initProject(join(pkg, "lockstep.yaml"));
    const yaml = readFileSync(join(pkg, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ../../openapi/swagger.json");
    expect(yaml).toContain('name: "Legacy"');
    expect(yaml).toContain('baseUrl: "https://api.legacy.test/v2"');
  });

  it("does not adopt an arbitrary YAML from a parent outside any repository", () => {
    const parent = mkdtempSync(join(tmpdir(), "lockstep-init-loose-"));
    copyFileSync(resolve("test/fixtures/formats/resend-trimmed.yaml"), join(parent, "someone-else.yaml"));
    const dir = join(parent, "app");
    mkdirSync(dir);
    const result = initProject(join(dir, "lockstep.yaml"));
    expect(result.stub).toBe(true);
  });

  it("names a Postman collection it cannot read and still writes the stub", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-postman-"));
    mkdirSync(join(dir, ".git"));
    copyFileSync(resolve("test/fixtures/formats/postman.json"), join(dir, "notes.postman_collection.json"));
    const result = initProject(join(dir, "lockstep.yaml"));
    expect(result.stub).toBe(true);
    const text = formatInit(result, dir);
    expect(text).toContain("notes.postman_collection.json is a Postman collection v2.1.0");
    expect(text).toContain("convert the collection to OpenAPI 3");
  });

  it("skips its own placeholder when init runs again beside a real spec", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-rerun-"));
    mkdirSync(join(dir, ".git"));
    initProject(join(dir, "lockstep.yaml"));
    copyFileSync(resolve("test/fixtures/formats/resend-trimmed.yaml"), join(dir, "resend.yaml"));
    const again = initProject(join(dir, "lockstep.yaml"), { force: true });
    expect(again.stub).toBe(false);
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ./resend.yaml");
    expect(yaml).not.toContain("stub: true");
  });

  it("leaves a relative server URL out of api.baseUrl and says why", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-relative-"));
    writeFileSync(join(dir, "openapi.json"), JSON.stringify({ openapi: "3.0.3", info: { title: "Rel", version: "1" }, servers: [{ url: "/v1" }], paths: {} }));
    const result = initProject(join(dir, "lockstep.yaml"));
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).not.toMatch(/^\s+baseUrl:/m);
    expect(yaml).toContain(`# Fill api.baseUrl: the spec's servers[0].url "/v1" is not an absolute URL.`);
    expect(formatInit(result, dir)).toContain('baseUrl not set: servers[0].url "/v1" is not an absolute URL');
  });
});

