import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readSdkIsolated } from "../src/read/isolate.js";
import { listSourceFiles } from "../src/read/files.js";

const roots: string[] = [];
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-read-isolate-"));
  roots.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("readSdkIsolated", () => {
  it("reads a source in a worker and hands back the model and a working witness", async () => {
    const root = resolve("test/fixtures/fleet/go");
    const read = await readSdkIsolated(root, { label: "formo-go" });
    expect(read.model.abstain).toBeUndefined();
    expect(read.model.label).toBe("formo-go");
    expect(read.model.sites).toMatchObject({ graph: 9, package: 9 });
    expect(read.witness.search(["user", "forms"]).length).toBeGreaterThan(0);
  });

  // The way a Python SDK used to hang a fleet run: the python3 reader never answers. Here a python3 that
  // sleeps stands in for it; the read ends at its deadline as "timeout", and the call never rejects.
  it("ends a read whose reader never answers as timeout, inside the deadline", async () => {
    const pidFile = join(tree({}), "python3.pid");
    const bin = tree({ "python3": `#!/bin/sh\necho $$ > ${pidFile}\nexec sleep 30\n` });
    chmodSync(join(bin, "python3"), 0o755);
    const sdk = tree({ "client.py": "class C:\n    def get(self):\n        return self._get('/x')\n" });
    const path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path ?? ""}`;
    try {
      const started = Date.now();
      // A heap size no other test uses: a fresh worker, started with this PATH.
      const read = await readSdkIsolated(sdk, { deadlineMs: 1500, maxHeapMb: 384, label: "slow" });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(read.model.abstain).toMatchObject({ code: "timeout", detail: "the read did not finish within 2 s" });
      expect(read.model).toMatchObject({ label: "slow", requests: [], graphShare: 0 });
      expect(read.witness.size).toBe(0);
      // OLD (cdcb7d67): the python3 child outlived the ended worker, its timeout timer gone with it. NEW: it is
      // killed with the worker; at most a zombie no thread reaps is left, never a running process.
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(pid).toBeGreaterThan(0);
      await new Promise((wait) => setTimeout(wait, 200));
      const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
      expect(state === "" || state.startsWith("Z")).toBe(true);
    } finally {
      process.env.PATH = path;
    }
  });

  it("turns a reader that throws into reader-failed with the message", async () => {
    const read = await readSdkIsolated(join(tmpdir(), "lockstep-no-such-source-dir"), { label: "missing" });
    expect(read.model.abstain?.code).toBe("reader-failed");
    expect(read.model.abstain?.detail).toMatch(/^the reader failed: ENOENT/);
  });

  it("turns an out-of-memory worker into reader-failed", async () => {
    const read = await readSdkIsolated(resolve("test/fixtures/fleet/go"), { maxHeapMb: 8 });
    expect(read.model.abstain?.code).toBe("reader-failed");
  });

  it("reads 200,000 call candidates in one file without overflowing the stack", async () => {
    const calls = Array.from({ length: 200_000 }, (_, index) => `\tv.Touch(${index})`).join("\n");
    const root = tree({ "big.go": `package big\n\nfunc (c *Client) All() {\n${calls}\n\tc.do("GET", "/v1/things")\n}\n` });
    expect(listSourceFiles(root).files.map((file) => file.rel)).toEqual(["big.go"]);
    const read = await readSdkIsolated(root, { deadlineMs: 120_000 });
    expect(read.model.abstain).toBeUndefined();
    expect(read.model.requests.map((fact) => fact.shape)).toEqual(["GET /v1/things"]);
  }, 180_000);

  it("runs several reads at once and keeps each one's answer", async () => {
    const [go, ruby, php] = await Promise.all(["go", "ruby", "php"].map((dir) => readSdkIsolated(resolve("test/fixtures/fleet", dir), { label: dir })));
    expect([go!.model.label, ruby!.model.label, php!.model.label]).toEqual(["go", "ruby", "php"]);
    expect([go!.model.languages, ruby!.model.languages, php!.model.languages]).toEqual([["go"], ["ruby"], ["php"]]);
  });
});
