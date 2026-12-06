import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inputUnavailable } from "../src/corpus-gate/compare.js";
import { cachePath, materialize, sha256Hex } from "../src/corpus-gate/fetch.js";
import * as run from "../src/corpus-gate/run.js";
import { childEnv, DEFAULT_PYTHON, runChild, runCorpus, runSpec, Slots, type ChildResult, type RunOptions } from "../src/corpus-gate/run.js";
import type { GateSpec, SpecResult } from "../src/corpus-gate/types.js";

function gateSpec(id: string, body: string, extra: Partial<GateSpec> = {}): GateSpec {
  return {
    id,
    name: id,
    url: "https://example.invalid/spec.yaml",
    pin: "content",
    sha256: sha256Hex(body),
    bytes: Buffer.byteLength(body),
    band: "small",
    format: "yaml",
    openapi: "3.0.3",
    category: "test",
    license: "test",
    ...extra,
  };
}

describe("corpus gate: fetching by hash", () => {
  let server: Server;
  let base = "";
  let body = "openapi: 3.0.3\ninfo: {title: t, version: '1'}\npaths: {}\n";
  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/yaml" });
      response.end(body);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    base = typeof address === "object" && address ? `http://127.0.0.1:${address.port}` : "";
  });
  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  it("caches the pinned bytes, refuses bytes that changed upstream, and re-fetches a tampered cache entry", async () => {
    const cache = mkdtempSync(join(tmpdir(), "corpus-gate-cache-"));
    const pinned = gateSpec("served", body, { url: `${base}/spec.yaml` });
    const first = await materialize(pinned, cache, { attempts: 1 });
    expect(first).toMatchObject({ ok: true, cached: false });
    expect(await materialize(pinned, cache, { attempts: 1 })).toMatchObject({ ok: true, cached: true });

    writeFileSync(cachePath(cache, pinned.sha256, "yaml"), "tampered");
    expect(await materialize(pinned, cache, { attempts: 1 })).toMatchObject({ ok: true, cached: false });
    expect(readFileSync(cachePath(cache, pinned.sha256, "yaml"), "utf8")).toBe(body);

    const original = body;
    body = `${original}# upstream edited\n`;
    const otherCache = mkdtempSync(join(tmpdir(), "corpus-gate-cache-"));
    const drifted = await materialize(pinned, otherCache, { attempts: 1 });
    expect(drifted).toMatchObject({ ok: false, class: "input-hash" });
    expect(existsSync(cachePath(otherCache, pinned.sha256, "yaml"))).toBe(false);
    body = original;
  });
});

describe("corpus gate: processes and scheduling", () => {
  it("kills the whole process group on timeout, so a grandchild server cannot outlive its stage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-group-"));
    const marker = join(dir, "grandchild-alive");
    const grandchild = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 1500)`;
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'ignore' }); setInterval(() => {}, 1000)`;
    const result = await runChild(process.execPath, ["-e", parent], { cwd: dir, env: process.env, timeoutMs: 400 });
    expect(result.timedOut).toBe(true);
    await new Promise((done) => setTimeout(done, 2000));
    expect(existsSync(marker)).toBe(false);
  });

  it("never hands a Lockstep token or other secret to a child", () => {
    const env = childEnv(1024, { PATH: "/bin", LOCKSTEP_TOKEN: "lk_live_x", GITHUB_TOKEN: "ghs_x", NODE_OPTIONS: "--inspect" });
    expect(env.LOCKSTEP_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.NODE_OPTIONS).toBe("--max-old-space-size=1024");
    expect(env.PATH).toBe("/bin");
  });

  it("passes children an allowlist, so cloud keys and database URLs never reach code generated from a third-party spec", () => {
    const env = childEnv(1024, {
      PATH: "/bin",
      HOME: "/home/x",
      UV_CACHE_DIR: "/cache/uv",
      LC_ALL: "C.UTF-8",
      AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
      GH_PAT: "github_pat_x",
      DATABASE_URL: "postgres://user:pw@db/x",
      STRIPE_KEY: "sk_test_x",
    });
    expect(Object.keys(env).sort()).toEqual(["HOME", "LC_ALL", "NODE_OPTIONS", "NO_COLOR", "PATH", "PYTHONDONTWRITEBYTECODE", "PYTHONNOUSERSITE", "PYTHONPATH", "UV_CACHE_DIR"]);
  });

  it("serves a waiting heavy spec before lighter ones that arrived later", async () => {
    const slots = new Slots(2);
    const order: string[] = [];
    await slots.acquire(1);
    const heavy = slots.acquire(2).then(() => order.push("heavy"));
    const light = slots.acquire(1).then(() => order.push("light"));
    slots.release(1);
    await heavy;
    slots.release(2);
    await light;
    expect(order).toEqual(["heavy", "light"]);
  });

  it("records specs the budget never reached as unmeasured instead of dropping them", async () => {
    let clock = 0;
    const ran: string[] = [];
    const fake = async (entry: GateSpec): Promise<SpecResult> => {
      ran.push(entry.id);
      clock += 10_000;
      return { id: entry.id, sha256: entry.sha256, band: entry.band, stages: {} as SpecResult["stages"], metrics: {}, seconds: 10 };
    };
    const specs = [gateSpec("a", "aaaa"), gateSpec("b", "bbb"), gateSpec("c", "cc")];
    const options = { jobs: 1, budgetSeconds: 15, now: () => clock, log: () => {} } as unknown as RunOptions;
    const results = await runCorpus(specs, options, fake);
    expect(ran).toEqual(["a", "b"]);
    expect(results.map((result) => result.failure?.class ?? "ran")).toEqual(["ran", "ran", "budget"]);
  });
});

describe("corpus gate: a kit that is less than a kit", () => {
  const child = (stdout: string, code = 0): ChildResult => ({ code, timedOut: false, stdout, stderr: "", seconds: 1 });

  it("fails Python when sdk.py defines no class, even though nothing failed to resolve", () => {
    expect(run.pythonStage(child("ok 0 0\n"))).toMatchObject({ status: "fail", class: "python-empty" });
    expect(run.pythonStage(child("ok 0 2\n"))).toMatchObject({ status: "pass" });
    expect(run.pythonStage(child("ok 14 20\n"))).toMatchObject({ status: "pass" });
  });

  it("fails typecheck when generate stops emitting the CLI or MCP server module", async () => {
    // A stand-in CLI: inspect and check succeed, generate writes only sdk.ts.
    const dir = mkdtempSync(join(tmpdir(), "corpus-gate-thin-kit-"));
    const cli = join(dir, "cli.mjs");
    writeFileSync(
      cli,
      [
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        "const [command, , , out] = process.argv.slice(2);",
        "if (command === 'inspect') console.log('1 operation · 1 resource');",
        "if (command === 'generate') { mkdirSync(out, { recursive: true }); writeFileSync(out + '/sdk.ts', 'export const x: number = 1;\\n'); }",
        "if (command === 'check') console.log('Result: PASS');",
      ].join("\n"),
    );
    const body = "openapi: 3.0.3\n";
    const entry = gateSpec("thin", body);
    const cache = mkdtempSync(join(tmpdir(), "corpus-gate-thin-cache-"));
    writeFileSync(cachePath(cache, entry.sha256, "yaml"), body);
    const require = createRequire(import.meta.url);
    const result = await runSpec(entry, {
      toolchain: {
        cli,
        tsc: join(dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
        typeRoots: dirname(dirname(require.resolve("@types/node/package.json"))),
        python: { command: process.execPath, args: ["-e", "process.exit(9)"] },
        heapMb: 512,
      },
      cacheDir: cache,
      workDir: mkdtempSync(join(tmpdir(), "corpus-gate-thin-work-")),
      jobs: 1,
      budgetSeconds: 60,
      checkLimit: 5,
      timeoutScale: 1,
      keep: false,
      log: () => {},
    });
    expect(result.stages.generate.status).toBe("pass");
    expect(result.stages.typecheck).toMatchObject({ status: "fail", class: "typecheck-missing", detail: "kit has no agent/cli.ts, agent/mcp-server.ts" });
  }, 60_000);
});

describe("corpus gate: a runner bug", () => {
  it("costs one row that the gate counts as worse, never the whole table", async () => {
    const specs = [gateSpec("a", "aaaa"), gateSpec("b", "bbb")];
    const options = { jobs: 2, budgetSeconds: 60, log: () => {} } as unknown as RunOptions;
    const results = await runCorpus(specs, options, async (entry) => {
      if (entry.id === "a") throw new Error("boom");
      return { id: entry.id, sha256: entry.sha256, band: entry.band, stages: {} as SpecResult["stages"], metrics: {}, seconds: 1 };
    });
    expect(results[0]).toMatchObject({ id: "a", failure: { stage: "input", class: "runner-error" } });
    expect(inputUnavailable(results[0] as SpecResult)).toBe(false);
    expect(results[1]?.id).toBe("b");
  });
});

describe("corpus gate: one spec end to end through the built CLI", () => {
  it("passes every stage on the widget fixture", async () => {
    const cli = resolve("dist/src/cli.js");
    expect(existsSync(cli), "run pnpm build first").toBe(true);
    const body = readFileSync("examples/widget/openapi.yaml", "utf8");
    const entry = gateSpec("widget", body);
    const cache = mkdtempSync(join(tmpdir(), "corpus-gate-e2e-cache-"));
    writeFileSync(cachePath(cache, entry.sha256, "yaml"), body);
    const require = createRequire(import.meta.url);
    const result = await runSpec(entry, {
      toolchain: {
        cli,
        tsc: join(dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
        typeRoots: dirname(dirname(require.resolve("@types/node/package.json"))),
        python: DEFAULT_PYTHON,
        heapMb: 2048,
      },
      cacheDir: cache,
      workDir: mkdtempSync(join(tmpdir(), "corpus-gate-e2e-work-")),
      jobs: 1,
      budgetSeconds: 600,
      checkLimit: 5,
      timeoutScale: 1,
      keep: false,
      log: () => {},
    });
    const statuses = Object.fromEntries(Object.entries(result.stages).map(([stage, value]) => [stage, value.status === "pass" ? "pass" : `${value.status} ${value.class} ${value.detail}`]));
    expect(statuses).toEqual({ input: "pass", parse: "pass", generate: "pass", typecheck: "pass", python: "pass", check: "pass" });
    expect(result.metrics).toMatchObject({ operations: 5, omitted: 0, typeErrors: 0 });
  }, 240_000);
});
