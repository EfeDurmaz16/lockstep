import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
});
