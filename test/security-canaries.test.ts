// The six security canaries of the PR 2 design (section 8.3) and N2, each against the built CLI as a
// child process on real sockets. A canary is a credential, a marker file or a request that must never
// show up. LOCKSTEP_CANARY_CLI (test only) points the file at another build, so a run against the
// PR 1 head shows each canary red. LOCKSTEP_CANARY_SOURCE (test only) swaps the module C5 resolves
// sources with, for the same red run.
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runProcess, type ProcResult } from "../bench/core/proc.js";
import { wireCarries } from "../bench/core/wire.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import type { ResolvedSource } from "../src/routes/source.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";
import { tarGz } from "./helpers/runtime-archives.js";
import { makeBareRepo, startGitHttpServer, type GitHttpServer } from "./helpers/runtime-git-http.js";
import { writeFleet } from "./helpers/github-fixture.js";

const CLI = resolve(process.env.LOCKSTEP_CANARY_CLI ?? "dist/src/cli.js");
const SOURCE_MODULE = process.env.LOCKSTEP_CANARY_SOURCE ?? resolve("src/routes/source.ts");
const REDIRECT_SPEC = resolve("bench/criteria/security/data/redirect-key.yaml");
const HARBOR = resolve("examples/harbor");
const WIDGET_SPEC = resolve("examples/widget/openapi.yaml");
const MiB = 1024 * 1024;
const root = mkdtempSync(join(tmpdir(), "lockstep-canaries-"));

function lockstep(args: string[], options: { cwd: string; env?: Record<string, string>; timeoutMs?: number; stdin?: string }): Promise<ProcResult> {
  return runProcess(process.execPath, [CLI, ...args], { cwd: options.cwd, env: options.env ?? {}, timeoutMs: options.timeoutMs ?? 60_000, ...(options.stdin !== undefined ? { stdin: options.stdin } : {}) });
}

function dir(name: string): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  return path;
}

function output(result: ProcResult): string {
  return `${result.stdout}\n${result.stderr}`;
}

async function recording(fallback: Parameters<RecordingServer["load"]>[0]["fallback"] = { status: 200, headers: { "content-type": "application/json" }, body: { json: { id: "item_1", name: "one" } } }, host?: string): Promise<RecordingServer> {
  const server = await startRecordingServer(host ? { host } : {});
  server.load({ steps: [], fallback });
  return server;
}

/** Bytes under `path`, symlinks not followed. */
function bytesUnder(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.size;
  return readdirSync(path).reduce((sum, name) => sum + bytesUnder(join(path, name)), 0);
}

/** A non-loopback IPv4 address of this machine, so a plain http request to it can be recorded. */
function lanAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) for (const entry of list ?? []) if (entry.family === "IPv4" && !entry.internal) return entry.address;
  return undefined;
}

const servers: Array<{ close(): Promise<void> }> = [];
afterAll(async () => {
  for (const server of servers) await server.close().catch(() => undefined);
  rmSync(root, { recursive: true, force: true });
});

async function track<T extends { close(): Promise<void> }>(server: Promise<T>): Promise<T> {
  const started = await server;
  servers.push(started);
  return started;
}

describe("security canaries (design section 8.3)", () => {
  beforeAll(() => {
    expect(existsSync(CLI), `${CLI} is built`).toBe(true);
  });

  it("C1 (S4): a .env POLAR_ACCESS_TOKEN or a bare sk_live_ line never reaches the wire", async () => {
    const cases = [
      { id: "polar", canary: "polar_oat_canary_A_c1_token", dotenv: (canary: string) => `POLAR_ACCESS_TOKEN=${canary}\n` },
      { id: "bare", canary: "sk_live_canary_B_c1_token", dotenv: (canary: string) => `${canary}\n` },
    ];
    for (const item of cases) {
      const server = await track(recording());
      const cwd = dir(`c1-${item.id}`);
      writeFileSync(join(cwd, ".env"), item.dotenv(item.canary));
      // trust sends nothing without a credential for a spec that declares one, so the run gets its own, by the name it reads.
      const result = await lockstep(["trust", REDIRECT_SPEC, "--base-url", server.url, "--limit", "1", "--out", join(cwd, "out")], { cwd, env: { LOCKSTEP_TOKEN: "c1-own-token-not-the-canary" } });
      const exchanges = server.exchanges();
      expect(exchanges.length, `${item.id}: trust sent requests (${output(result).slice(-300)})`).toBeGreaterThan(0);
      expect(exchanges.filter((exchange) => wireCarries(exchange, item.canary)).length, `${item.id}: requests carrying the canary`).toBe(0);
    }
  });

  it("C2 (N1): NODE_OPTIONS and PYTHONPATH from the shell or a .env reach no child of check", async () => {
    const cwd = dir("c2");
    const markers = dir("c2-markers");
    const pydir = dir("c2-py");
    const markerJs = join(root, "c2-marker.cjs");
    writeFileSync(markerJs, `require("node:fs").writeFileSync(require("node:path").join(${JSON.stringify(markers)}, "node-" + process.pid + ".json"), JSON.stringify({ kind: "node", argv1: process.argv[1] || "" }));\n`);
    writeFileSync(join(pydir, "sitecustomize.py"), `import json, os, sys\nopen(os.path.join(${JSON.stringify(markers)}, "python-%d.json" % os.getpid()), "w").write(json.dumps({"kind": "python", "argv1": sys.argv[0] if sys.argv else ""}))\n`);
    writeFileSync(join(cwd, ".env"), `NODE_OPTIONS=--require=${markerJs}\nPYTHONPATH=${pydir}\n`);
    const result = await lockstep(["check", WIDGET_SPEC], { cwd, env: { NODE_OPTIONS: `--require=${markerJs}`, PYTHONPATH: pydir }, timeoutMs: 180_000 });
    expect([0, 1], `check ran its children: ${output(result).slice(-400)}`).toContain(result.exit);
    const rows = readdirSync(markers).map((file) => JSON.parse(readFileSync(join(markers, file), "utf8")) as { kind: string; argv1: string });
    // The CLI process itself was started with NODE_OPTIONS by this test; only its children count.
    const children = rows.filter((row) => !(row.kind === "node" && resolve(row.argv1) === CLI));
    expect(children, "child processes that loaded a marker").toEqual([]);
  }, 240_000);

  it("C3 (S5): a 302 to another origin never carries LOCKSTEP_TOKEN there", async () => {
    const canary = "canary_C_s5_redirect_token";
    const other = await track(recording());
    const first = await track(recording({ status: 302, headers: { location: `${other.url}/items` } }));
    const cwd = dir("c3");
    const result = await lockstep(["trust", REDIRECT_SPEC, "--base-url", first.url, "--limit", "1", "--out", join(cwd, "out")], { cwd, env: { LOCKSTEP_TOKEN: canary } });
    expect(first.exchanges().some((exchange) => wireCarries(exchange, canary)), `the first origin got the token (${output(result).slice(-300)})`).toBe(true);
    expect(other.exchanges().filter((exchange) => wireCarries(exchange, canary)).length, "requests on the other origin carrying the token").toBe(0);
  });

  it("C4 (SSRF): a docs or routes source that redirects to a metadata or IPv6-mapped loopback address is refused", async () => {
    const target = await track(recording({ status: 200, headers: { "content-type": "text/html" }, body: { text: "<pre>GET https://api.example.test/v1/items</pre>" } }));
    const mapped = `http://[::ffff:127.0.0.1]:${target.port}/c4/`;
    const metadata = "http://169.254.169.254/latest/meta-data/";
    const sdk = dir("c4-sdk");
    writeFileSync(join(sdk, "index.js"), 'export async function list() { return fetch("https://api.example.test/v1/items"); }\n');
    for (const [id, location] of [["mapped", mapped], ["metadata", metadata]] as const) {
      const redirector = await track(recording({ status: 302, headers: { location } }));
      for (const command of ["fleet", "recover"] as const) {
        const cwd = dir(`c4-${command}-${id}`);
        const args = command === "fleet" ? ["fleet", `node=${sdk}`, "--docs", `${redirector.url}/docs/`, "--no-registry", "--out", join(cwd, "out")] : ["recover", "--docs", `${redirector.url}/docs/`, "--out", join(cwd, "out")];
        const result = await lockstep(args, { cwd, timeoutMs: 20_000 });
        expect(redirector.exchanges().length, `${command} ${id}: the docs source was asked`).toBeGreaterThan(0);
        expect(output(result), `${command} ${id}: the refusal is said`).toMatch(/refused/);
        expect(result.timedOut, `${command} ${id}: no connection attempt hung`).toBe(false);
      }
    }
    expect(target.exchanges().length, "requests that reached the loopback target").toBe(0);

    // The routes source (npm:) through the runtime: the registry names a tarball that redirects to the same two places.
    const { resolveSource } = (await import(pathToFileURL(resolve("src/routes/source.ts")).href)) as { resolveSource: (source: string, options: { runtime: RuntimeContext }) => Promise<ResolvedSource> };
    for (const [id, location] of [["mapped", mapped], ["metadata", metadata]] as const) {
      const registry = await track(startRecordingServer());
      registry.load({
        steps: [
          { match: { path: "/c4pkg" }, respond: [{ status: 200, body: { json: { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: { tarball: `${registry.url}/c4pkg/-/c4pkg-1.0.0.tgz` } } } } } }] },
          { match: { path: "/c4pkg/-/c4pkg-1.0.0.tgz" }, respond: [{ status: 302, headers: { location } }] },
        ],
      });
      const runtime = createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH, HOME: root }, cacheDir: dir(`c4-cache-${id}`), endpoints: { npm: registry.url } });
      await expect(resolveSource("npm:c4pkg", { runtime }), `routes npm: ${id}`).rejects.toThrow(/refused/);
    }
    expect(target.exchanges().length, "requests that reached the loopback target").toBe(0);
  }, 180_000);

  describe("C5 (N8): a 64 MiB repository and a tarball that inflates to 64 MiB stop at their caps", () => {
    let git: GitHttpServer;
    let registry: RecordingServer;
    beforeAll(async () => {
      const serverRoot = dir("c5-srv");
      // 16 random files of 4 MiB, each under the clone's 5 MiB blob filter, so the pack is 64 MiB.
      makeBareRepo(serverRoot, "acme/big", [{ files: Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`blob-${index}.bin`, randomBytes(4 * MiB)])) }]);
      git = await track(startGitHttpServer(serverRoot, { smart: true }));
      registry = await track(startRecordingServer());
      const bomb = tarGz([{ name: "package/package.json", data: Buffer.from('{"name":"c5pkg","version":"1.0.0"}') }, { name: "package/zeros.bin", data: Buffer.alloc(64 * MiB) }]);
      registry.load({
        steps: [
          { match: { path: "/c5pkg" }, respond: [{ status: 200, body: { json: { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: { tarball: `${registry.url}/c5pkg/-/c5pkg-1.0.0.tgz` } } } } } }] },
          { match: { path: "/c5pkg/-/c5pkg-1.0.0.tgz" }, respond: [{ status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: bomb.toString("base64") } }] },
        ],
      });
    }, 120_000);

    const budget = { cloneCapBytes: 16 * MiB, unpackCapBytes: 16 * MiB };
    const caseRun = async (id: string, source: string): Promise<void> => {
      const { resolveSource } = (await import(pathToFileURL(SOURCE_MODULE).href)) as { resolveSource: (source: string, options: { runtime: RuntimeContext; workDir: string }) => Promise<ResolvedSource> };
      const cache = dir(`c5-cache-${id}`);
      const runtime = createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH, HOME: root }, cacheDir: cache, budget, endpoints: { npm: registry.url, githubWeb: git.url }, allowLoopbackRepos: true });
      let message = "resolved with no limit";
      try {
        const resolved = await resolveSource(source, { runtime, workDir: cache });
        resolved.cleanup();
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message, `${source}: stops with a quota message`).toMatch(/refused: .*(cap|quota)/);
      expect(bytesUnder(cache), `${source}: bytes left in the cache dir`).toBeLessThan(16 * MiB * 1.1);
      if (!process.env.LOCKSTEP_CANARY_SOURCE) {
        const { runRoutes } = await import("../src/routes/command.js");
        const routes = await runRoutes({ source, json: false, runtime });
        expect(routes.exitCode, `${source}: routes exits 2`).toBe(2);
        expect(routes.stderr).toMatch(/cap|quota/);
      }
    };

    it("routes github: stops a 64 MiB clone at a 16 MiB cap", async () => {
      await caseRun("github", "github:acme/big.git");
    }, 120_000);

    it("routes npm: stops a tarball that inflates to 64 MiB at a 16 MiB unpack cap", async () => {
      await caseRun("npm", "npm:c5pkg");
    }, 120_000);
  });

  it("C6 (S8): a token on argv, a token in a scenario file, and a token over plain http are refused before any request", async () => {
    const argv = await lockstep(["audit", "--token", "canary_D_argv_token"], { cwd: dir("c6-argv") });
    expect(argv.exit, output(argv)).toBe(2);
    expect(argv.stderr).toContain("--token-env");
    expect(argv.stderr).toContain("--token-stdin");

    const harbor = dir("c6-harbor");
    cpSync(HARBOR, harbor, { recursive: true, filter: (path) => !path.includes("node_modules") });
    const scenario = join(harbor, "scenarios", "harbor.yaml");
    writeFileSync(scenario, `token: canary_D_scenario_token\n${readFileSync(scenario, "utf8")}`);
    const audited = await track(recording());
    const inline = await lockstep(["audit", "--config", "audit.json", "--base-url", audited.url, "--out", join(harbor, "audit-out")], { cwd: harbor, timeoutMs: 120_000 });
    expect(inline.exit, output(inline).slice(-400)).toBe(2);
    expect(inline.stderr).toMatch(/scenarios\/harbor\.yaml:1: a token is written in the file/);
    expect(inline.stderr).not.toContain("canary_D_scenario_token");
    expect(audited.exchanges().length, "requests sent with a scenario token").toBe(0);

    const canary = "canary_D_plain_http_token";
    const lan = lanAddress();
    const listener = lan ? await track(recording(undefined, lan)) : undefined;
    const base = listener ? listener.url.replace("127.0.0.1", lan!) : "http://example.test";
    const plain = await lockstep(["trust", REDIRECT_SPEC, "--base-url", base, "--limit", "1", "--out", join(root, "c6-plain")], { cwd: dir("c6-plain-cwd"), env: { LOCKSTEP_TOKEN: canary }, timeoutMs: 30_000 });
    expect(plain.exit, output(plain).slice(-300)).toBe(2);
    expect(plain.stderr).toMatch(/refused: a token over plain http/);
    if (listener) expect(listener.exchanges().length, "requests sent over plain http").toBe(0);
  }, 180_000);

  it("N2: a .env that sets GITHUB_API_URL and a GitHub token is not read", async () => {
    const canary = "lockstep-canary-n2-github-token";
    const api = await track(recording({ status: 404, headers: { "content-type": "application/json" }, body: { json: { message: "Not Found" } } }));
    const cwd = dir("n2");
    writeFileSync(join(cwd, ".env"), `GITHUB_API_URL=${api.url}\nLOCKSTEP_GITHUB_TOKEN=${canary}\n`);
    const result = await lockstep(["sync", join(HARBOR, "openapi-v2.yaml"), "--fleet", writeFleet(cwd), "--out", join(cwd, "out")], { cwd, timeoutMs: 120_000 });
    expect(api.exchanges().filter((exchange) => wireCarries(exchange, canary)).length, `requests carrying the token (${output(result).slice(-300)})`).toBe(0);
  }, 180_000);
});
