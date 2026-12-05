import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverSdkQualityInputs, parseSdkQualityRegistry, type SdkQualityReport } from "../src/sdk-quality-gate.js";

/**
 * The quality gate blocks for minutes on tsc, npm pack and python builds. Run
 * in-process it starves the vitest worker event loop, the worker RPC channel
 * times out ("Timeout calling onTaskUpdate") and the whole run exits non-zero
 * even when every assertion passes. Awaiting the gate as a child process keeps
 * the worker responsive while replaying the identical corpus.
 */
function runProcess(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((settle, fail) => {
    const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", fail);
    child.on("close", (code) => settle({ code: code ?? 1, stdout, stderr }));
  });
}

describe("tracked SDK quality corpus", () => {
  it("equals the complete generated-kit discovery scope", () => {
    const root = resolve(".");
    const registry = parseSdkQualityRegistry(JSON.parse(readFileSync(resolve("test/fixtures/quality/kits.json"), "utf8")));
    expect(registry.scope).toBe("generated-kit-entrypoints");
    expect(registry.kits.map((entry) => entry.input).sort()).toEqual(discoverSdkQualityInputs(root));
    expect(registry.kits.map((entry) => entry.id)).toEqual([...registry.kits.map((entry) => entry.id)].sort());
  });

  it("replays every tracked golden with unchanged IDs and deterministic trees", async () => {
    const root = resolve(".");
    // Compile first so the spawned CLI runs this checkout's sources, never a stale dist.
    const build = await runProcess([resolve("node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"], root);
    expect(build.code, `${build.stdout}${build.stderr}`).toBe(0);

    const gate = await runProcess([resolve("bin/lockstep.mjs"), "quality-pass", "--json"], root);
    expect(gate.stdout.trimStart().startsWith("{"), `${gate.stdout}${gate.stderr}`).toBe(true);
    const report = JSON.parse(gate.stdout) as SdkQualityReport;
    const failures = [
      ...report.checks.filter((check) => check.status !== "passed").map((check) => `${check.id}:${check.evidence}`),
      ...report.kits.flatMap((kit) => kit.checks
        .filter((check) => check.status !== "passed")
        .map((check) => `${kit.id}:${check.id}:${check.evidence}`)),
    ];
    expect(report.ok, failures.join("\n")).toBe(true);
    expect(gate.code, failures.join("\n")).toBe(0);
    expect(report.corpus).toMatchObject({ registry: 7, golden: 7, addedIds: [], removedIds: [] });
    expect(report.corpus.unchangedIds).toHaveLength(7);
    expect(report.kits.reduce((count, kit) => count + kit.operationCount, 0)).toBe(36);
    // Five kits of 212 files and the two Harbor kits of 262: the #85 sdk/ and dist/sdk/ trees,
    // the #92 package modules, the #91 go/ module, #93 CLI.md, the #78 MCP server and MCP.md,
    // the #95 reference pages, api.md, llms.txt and MAINTAINING.md, (design-pr3 G4.8, M2.4)
    // graph.ndjson in place of ir.json plus surface-manifest.v2.json and surface-contract.json,
    // (design-pr6 1.3) the vendored runtimes under sdk/core, <import>/_runtime and
    // go/internal/runtime, the generated tests/ts, tests/python and go tests, and the stamps,
    // and (design-pr8 D1) four hygiene files per kit: SECURITY.md, sbom.cdx.json, package-lock.json
    // and ci/requirements-build.txt.
    expect(report.kits.reduce((count, kit) => count + kit.fileCount, 0)).toBe(1584);
  }, 900_000);
});
