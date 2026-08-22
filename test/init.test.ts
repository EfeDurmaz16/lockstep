import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatInit, initProject } from "../src/init.js";

describe("lockstep init", () => {
  it("writes yaml, adapters, stub spec, and a scenario file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-"));
    const result = initProject(join(dir, "lockstep.yaml"));
    expect(result.written.some((path) => path.endsWith("lockstep.yaml"))).toBe(true);
    expect(existsSync(join(dir, "adapters/python.py"))).toBe(true);
    expect(existsSync(join(dir, "adapters/typescript.ts"))).toBe(true);
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(true);
    expect(existsSync(join(dir, "scenarios/proposed.yaml"))).toBe(true);
    expect(readFileSync(join(dir, "lockstep.yaml"), "utf8")).toContain("spec: ./openapi.yaml");
    expect(formatInit(result, dir)).toContain("Wire adapters/");
  });

  it("points api.spec at an existing openapi.json instead of writing a stub yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-json-"));
    writeFileSync(join(dir, "openapi.json"), JSON.stringify({ openapi: "3.1.0", info: { title: "Grain", version: "0" }, paths: {} }));
    const result = initProject(join(dir, "lockstep.yaml"));
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
    expect(result.skipped.some((path) => path.endsWith("openapi.yaml"))).toBe(true);
    expect(readFileSync(join(dir, "lockstep.yaml"), "utf8")).toContain("spec: ./openapi.json");
    expect(readFileSync(join(dir, "lockstep.yaml"), "utf8")).not.toContain("spec: ./openapi.yaml");
  });

  it("refuses to overwrite yaml without --force and keeps an existing spec", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-init-"));
    initProject(join(dir, "lockstep.yaml"));
    writeFileSync(join(dir, "openapi.yaml"), "openapi: 3.0.3\ninfo: { title: Mine, version: '1' }\npaths: {}\n");
    expect(() => initProject(join(dir, "lockstep.yaml"))).toThrow(/already exists/);
    const again = initProject(join(dir, "lockstep.yaml"), { force: true });
    expect(again.skipped.some((path) => path.endsWith("openapi.yaml"))).toBe(true);
    expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toContain("title: Mine");
  });
});
