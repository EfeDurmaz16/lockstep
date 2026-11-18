// A verdict written to a pipe must arrive whole. On macOS process.stdout is asynchronous on a pipe,
// so a command that called process.exit() right after writing lost everything past the 64 KiB pipe
// buffer: `lockstep diff --json | jq` read cut JSON. Real child process, real pipe, a reader that
// reads while the child writes.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const CLI = resolve("dist/src/cli.js");
const dir = mkdtempSync(join(tmpdir(), "lockstep-pipe-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** n resources, one required response field renamed in each: diff --json is far past 64 KiB. */
function spec(n: number, field: string): string {
  const lines = ["openapi: 3.0.3", "info: { title: Bulk, version: '1' }", "paths:"];
  for (let i = 0; i < n; i += 1) {
    lines.push(`  /v1/r${i}/{id}:`, "    get:", `      operationId: getR${i}`, "      parameters:", "        - { name: id, in: path, required: true, schema: { type: string } }", "      responses:", "        '200':", "          description: ok", "          content:", "            application/json:", "              schema:", `                $ref: '#/components/schemas/R${i}'`);
  }
  lines.push("components:", "  schemas:");
  for (let i = 0; i < n; i += 1) lines.push(`    R${i}:`, "      type: object", `      required: [id, ${field}]`, "      properties:", "        id: { type: string }", `        ${field}: { type: string }`, "        note: { type: string }");
  return `${lines.join("\n")}\n`;
}

function piped(args: string[]): Promise<{ code: number | null; stdout: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.resume();
    child.on("close", (code) => done({ code, stdout: Buffer.concat(chunks).toString("utf8") }));
  });
}

describe("a verdict on a pipe", () => {
  it("diff --json past the pipe buffer is complete JSON, and keeps its exit code", async () => {
    const n = 300;
    writeFileSync(join(dir, "v1.yaml"), spec(n, "label"));
    writeFileSync(join(dir, "v2.yaml"), spec(n, "title"));
    const { code, stdout } = await piped(["diff", join(dir, "v1.yaml"), join(dir, "v2.yaml"), "--json"]);
    expect(stdout.length).toBeGreaterThan(64 * 1024);
    const report = JSON.parse(stdout) as { changes?: unknown[] };
    expect(Array.isArray(report.changes)).toBe(true);
    expect(code).toBe(0);
  }, 120_000);
});
