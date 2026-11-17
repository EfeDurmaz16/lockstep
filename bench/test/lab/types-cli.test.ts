// Moved from test/loud-cli.test.ts with the `types` command (PR 1, K2): the lab entry point takes
// --type and --url as value flags instead of refusing --url as unknown. Runs the built bench CLI
// (`pnpm build:bench`) against a real HTTP server.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const BENCH = resolve("dist/bench/cli.js");

function run(cwd: string, args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [BENCH, ...args], { cwd, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

describe("bench lab types takes its value flags", () => {
  it("runs types --type --url instead of refusing --url as unknown", async () => {
    expect(existsSync(BENCH), "run pnpm build:bench first").toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "bench-types-"));
    writeFileSync(join(dir, "note.d.ts"), "export interface Note {\n  id: string;\n  title: string;\n}\n");
    const server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: 7 }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const result = await run(dir, ["lab", "types", "note.d.ts", "--type", "Note", "--url", `${url}/notes/7`]);
      expect(result.stderr).not.toContain("unknown flag");
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("title");
    } finally {
      await new Promise((done) => server.close(done));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
