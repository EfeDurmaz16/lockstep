import { spawnSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";

const MALFORMED_PATHS = `openapi: 3.1.0
info:
  title: Malformed paths
  version: 1.0.0
paths:
  - /widgets
`;

describe("OpenAPI document validation", () => {
  it("rejects a declared paths value that is not an object", () => {
    expect(() => parseOpenApi("malformed-paths.yaml", MALFORMED_PATHS)).toThrow(
      "malformed-paths.yaml is not an OpenAPI document: paths must be an object.",
    );
  });

  it("makes check exit non-zero instead of reporting a vacuous pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-malformed-paths-"));
    const buildDir = mkdtempSync(join(tmpdir(), "lockstep-malformed-paths-build-"));
    const spec = join(dir, "malformed-paths.yaml");
    writeFileSync(spec, MALFORMED_PATHS);
    const build = spawnSync(process.execPath, [
      resolve("node_modules/typescript/bin/tsc"),
      "-p",
      resolve("tsconfig.build.json"),
      "--outDir",
      buildDir,
    ], { encoding: "utf8" });
    expect(build.status, build.stderr).toBe(0);
    writeFileSync(join(buildDir, "package.json"), JSON.stringify({ type: "module" }));
    symlinkSync(resolve("node_modules"), join(buildDir, "node_modules"), "dir");

    const result = spawnSync(process.execPath, [join(buildDir, "src/cli.js"), "check", spec], {
      cwd: dir,
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("paths must be an object");
    expect(result.stdout).not.toContain("PASS");
  });
});
