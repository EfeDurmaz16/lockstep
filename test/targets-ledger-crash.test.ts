import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LEDGER_FILE } from "../src/targets/ledger.js";
import { SHOP, startUpstream, tempDir } from "./fixtures/targets/harness.js";

// A run that dies must not leave what it created on the API. One process creates a resource
// through the proxy and is killed with SIGKILL; a second, fresh process reads the ledger file and
// tears down. The "API" is a recording server in this test process, so it sees both.
//
// The children import the built files (dist/src, or LOCKSTEP_TEST_DIST as in contract-specs),
// because Node cannot run this repo's TypeScript sources directly. Run `pnpm build` first.
const DIST = resolve(process.env.LOCKSTEP_TEST_DIST ?? "dist");
const CREATE = resolve("test/fixtures/targets/crash-create.mjs");
const TEARDOWN = resolve("test/fixtures/targets/crash-teardown.mjs");

const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

describe("a killed run", () => {
  it("is cleaned up by a fresh process from the ledger file: the API sees the DELETE", async () => {
    expect(existsSync(join(DIST, "src/targets/proxy.js")), `${DIST}/src/targets/proxy.js is missing: run pnpm build`).toBe(true);
    const upstream = await startUpstream();
    upstream.widgets.set("w_theirs", { id: "w_theirs", name: "not ours" });
    const temp = tempDir("crash");
    closers.push(() => upstream.close(), () => temp.remove());
    const args = [DIST, resolve(SHOP), upstream.baseUrl, temp.dir];

    // 1. The run that dies.
    const child = spawn(process.execPath, [CREATE, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    closers.push(() => child.kill("SIGKILL"));
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const line = await new Promise<string>((done, fail) => {
      let out = "";
      const timer = setTimeout(() => fail(new Error(`the child said nothing in 30 s; stderr: ${stderr}`)), 30_000);
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        if (out.includes("\n")) {
          clearTimeout(timer);
          done(out.trim());
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`the child exited with ${code} before it created anything; stderr: ${stderr}`));
      });
    });
    expect(line).toBe("CREATED 201 w_1");
    const exited = new Promise<NodeJS.Signals | null>((done) => child.removeAllListeners("exit").on("exit", (_code, signal) => done(signal)));
    child.kill("SIGKILL");
    expect(await exited).toBe("SIGKILL");

    // What the dead run left: the resource on the API, and one line in the ledger file.
    expect(upstream.widgets.has("w_1")).toBe(true);
    expect(upstream.seen()).toEqual(["POST /root/widgets"]);
    const lines = readFileSync(join(temp.dir, LEDGER_FILE), "utf8").trim().split("\n").map((text) => JSON.parse(text) as { t: string; entry?: { id: string; subject: string } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ t: "created", entry: { subject: "ts", id: "w_1", resource: "widgets", remove: { operationKey: "DELETE /widgets/{id}", path: { id: "w_1" } } } });

    // 2. A fresh process tears down from the file.
    // Not spawnSync: the API lives in this process and must keep answering while the child runs.
    const done = await new Promise<{ status: number | null; stdout: string; stderr: string }>((finish) => {
      const fresh = spawn(process.execPath, [TEARDOWN, ...args], { stdio: ["ignore", "pipe", "pipe"] });
      closers.push(() => fresh.kill("SIGKILL"));
      let stdout = "";
      let errors = "";
      fresh.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      fresh.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
      fresh.on("exit", (status) => finish({ status, stdout, stderr: errors }));
    });
    expect(done.status, done.stderr).toBe(0);
    const result = JSON.parse(done.stdout.trim().split("\n").pop()!) as { before: string[]; report: { removed: number; failed: unknown[]; skipped: number }; pending: string[]; stray: [number, string | null] };
    expect(result.before).toEqual(["w_1"]);
    expect(result.report).toEqual({ removed: 1, failed: [], skipped: 0 });
    expect(result.pending).toEqual([]);
    expect(result.stray).toEqual([599, "not-own-resource"]);

    // The API saw exactly one DELETE, of the resource the dead run made, from the control subject.
    expect(upstream.seen()).toEqual(["POST /root/widgets", "DELETE /root/widgets/w_1"]);
    expect(upstream.widgets.has("w_1")).toBe(false);
    expect(upstream.widgets.has("w_theirs")).toBe(true);
    const deleted = upstream.server.exchanges()[1]!.request.headers;
    expect(deleted.find(([name]) => name === "user-agent")?.[1]).toContain("subject control)");
    expect(deleted).toContainEqual(["x-lockstep-run", "teardown-run"]);
    const after = readFileSync(join(temp.dir, LEDGER_FILE), "utf8").trim().split("\n").map((text) => JSON.parse(text) as { t: string });
    expect(after.map((row) => row.t)).toEqual(["created", "removed"]);
  }, 120_000);
});
