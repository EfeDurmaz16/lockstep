// generate prints the capability ledger per target, and --strict refuses a kit in which a target omits a construct
// the spec declares (design-pr3 4.15). Runs the built CLI from a scratch directory; no HTTP.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/src/cli.js");
const TRAP = resolve("test/fixtures/traps-pr3/binary-sse.yaml");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-strict-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function generate(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [CLI, "generate", TRAP, ...args, "--skip-go-gate"], { cwd: scratch, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe("generate and the capability ledger", () => {
  // The SDKs send the octet-stream body; the CLI, MCP and docs, which read the legacy view, omit the operation.
  it("--strict exits 1, lists the omitted rows and writes nothing", () => {
    const out = join(scratch, "strict");
    const run = generate("--strict", "--out", out);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("generate --strict: 3 ledger rows omitted; nothing written");
    for (const target of ["cli", "mcp", "docs"]) {
      expect(run.stderr).toContain(`  ${target} operation POST /files: the application/octet-stream request body is sent by the SDKs only`);
    }
    for (const target of ["ts", "python", "go"]) expect(run.stderr).not.toContain(`  ${target} operation POST /files`);
    expect(existsSync(out)).toBe(false);
  });

  it("without --strict writes the kit and prints the counts per target", () => {
    const run = generate("--out", join(scratch, "plain"));
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^ledger ts \d+ kept, \d+ degraded, 0 omitted$/m);
    expect(run.stdout).toMatch(/^ledger docs \d+ kept, \d+ degraded, 1 omitted$/m);
  });
});
