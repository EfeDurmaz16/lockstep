import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { assetUrl, cachedBinaryPath, EngineRefused, reducedCoverageBanner, resolveEngine, type ResolvedEngine } from "../src/change/wire/engine.js";
import { EngineFailed, runOasdiff, type OasdiffRow } from "../src/change/wire/oasdiff.js";
import { OASDIFF_PIN, type OasdiffPin } from "../src/change/wire/pin.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import type { Respond } from "../src/wirekit/script.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";

const STUB = join(import.meta.dirname, "helpers/oasdiff-stub.mjs");
const FIX = join(import.meta.dirname, "fixtures/change");
const SPECS = join(FIX, "oasdiff/specs");
const ACME_ROWS = JSON.parse(readFileSync(join(FIX, "oasdiff-pin/acme.oasdiff.json"), "utf8")) as OasdiffRow[];
const PLATFORM = "darwin-arm64" as const;

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-wire-engine-"));
  roots.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function runtimeFor(root: string, extra: Record<string, string> = {}, githubWeb?: string): RuntimeContext {
  return createRuntimeContext({
    cwd: root,
    processEnv: { PATH: process.env.PATH, HOME: process.env.HOME, ...extra },
    cacheDir: join(root, "cache"),
    ...(githubWeb ? { endpoints: { githubWeb } } : {}),
  });
}

/** A copy of the stub program in its own folder, with an optional stub.json beside it. */
function stubAt(dir: string, config: Record<string, unknown> = {}, name = "oasdiff"): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  copyFileSync(STUB, path);
  chmodSync(path, 0o755);
  writeFileSync(join(dir, "stub.json"), JSON.stringify({ fixtures: FIX, ...config }));
  return path;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const acme = () => ({
  base: { text: readFileSync(join(SPECS, "acme-v1.yaml"), "utf8"), name: "acme-v1.yaml" },
  head: { text: readFileSync(join(SPECS, "acme-v2.yaml"), "utf8"), name: "acme-v2.yaml" },
});

/** The real pin with this platform's binary sha256 replaced (the stub stands in for the binary). */
function binaryPinFor(sha: string): OasdiffPin {
  return { ...OASDIFF_PIN, binarySha256: { ...OASDIFF_PIN.binarySha256, [PLATFORM]: sha } };
}

function asOasdiff(engine: ResolvedEngine): Extract<ResolvedEngine, { kind: "oasdiff" }> {
  if (engine.kind !== "oasdiff") throw new Error(`expected oasdiff, got native: ${engine.info.detail}`);
  return engine;
}

describe("resolveEngine without a network", () => {
  it("uses a cached binary whose sha256 equals the pinned binary sha256, and runs it through runtime.spawn", async () => {
    const root = tempDir();
    const runtime = runtimeFor(root);
    const bin = cachedBinaryPath(runtime, PLATFORM);
    stubAt(join(bin, ".."));
    const pin = binaryPinFor(sha256(readFileSync(bin)));
    const engine = asOasdiff(await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin));
    expect(engine.info).toMatchObject({ name: "oasdiff", version: "1.38.0", from: "cache", table: "1.38.0" });
    expect(bin).toBe(join(root, "cache", "tools", "oasdiff", "1.38.0", PLATFORM, "oasdiff"));
    const { base, head } = acme();
    expect(await runOasdiff(engine, base, head, runtime)).toEqual(ACME_ROWS);
  });

  it("drops a cached binary whose bytes are not the pinned binary, even when the record beside it was rewritten to match; offline that is a miss that runs native with the banner", async () => {
    const root = tempDir();
    const runtime = runtimeFor(root);
    const bin = cachedBinaryPath(runtime, PLATFORM);
    stubAt(join(bin, ".."));
    // Whoever replaced the binary also rewrote the record: the pin, not the record, decides.
    writeFileSync(`${bin}.sha256`, `${sha256(readFileSync(bin))}\n`);
    const engine = await resolveEngine(runtime, { platform: PLATFORM, offline: true });
    expect(engine.kind).toBe("native");
    if (engine.kind !== "native") return;
    expect(engine.info).toMatchObject({ why: "no-binary", coverage: "reduced" });
    expect(existsSync(bin)).toBe(false);
    expect(reducedCoverageBanner(engine.info, 12)).toMatch(/^REDUCED WIRE COVERAGE: oasdiff 1\.38\.0 was not available \(offline and .*\); 12 rule families were not checked$/);
    await expect(resolveEngine(runtime, { platform: PLATFORM, offline: true, engine: "oasdiff" })).rejects.toMatchObject({ name: "EngineRefused", code: "download" });
  });

  it("takes LOCKSTEP_OASDIFF only when it reports the pinned version", async () => {
    const root = tempDir();
    const good = stubAt(join(root, "good"));
    const engine = asOasdiff(await resolveEngine(runtimeFor(root, { LOCKSTEP_OASDIFF: good }), { platform: PLATFORM, offline: true }));
    expect(engine.info.from).toBe("env");
    expect(engine.path).toBe(good);
    const old = stubAt(join(root, "old"), { version: "1.37.0" });
    const refused = resolveEngine(runtimeFor(root, { LOCKSTEP_OASDIFF: old }), { platform: PLATFORM });
    await expect(refused).rejects.toBeInstanceOf(EngineRefused);
    await expect(refused).rejects.toMatchObject({ code: "version", message: expect.stringContaining("reports oasdiff 1.37.0") });
    await expect(resolveEngine(runtimeFor(root, { LOCKSTEP_OASDIFF: "bin/oasdiff" }), {})).rejects.toMatchObject({ code: "version" });
  });

  it("runs native for another dialect or on request, and refuses an unsupported platform only when oasdiff is demanded", async () => {
    const runtime = runtimeFor(tempDir());
    expect((await resolveEngine(runtime, { dialect: "swagger2" })).info).toMatchObject({ name: "native", why: "dialect", coverage: "reduced" });
    expect((await resolveEngine(runtime, { engine: "native" })).info).toMatchObject({ name: "native", why: "requested" });
    expect((await resolveEngine(runtime, { platform: "unsupported" })).info).toMatchObject({ name: "native", why: "no-binary" });
    await expect(resolveEngine(runtime, { platform: "unsupported", engine: "oasdiff" })).rejects.toMatchObject({ code: "platform" });
  });
});

describe("resolveEngine downloading from a loopback release host", () => {
  let server: RecordingServer;
  let archive: Uint8Array;
  let status = 200;
  beforeAll(async () => {
    const dir = tempDir();
    stubAt(join(dir, "pkg"));
    writeFileSync(join(dir, "pkg", "LICENSE"), "Apache-2.0\n");
    execFileSync("tar", ["-czf", join(dir, "a.tar.gz"), "-C", join(dir, "pkg"), "oasdiff", "LICENSE"]);
    archive = new Uint8Array(readFileSync(join(dir, "a.tar.gz")));
    server = await startRecordingServer({
      responder: (request): Respond | undefined => {
        if (status !== 200) return { status };
        // The release URL redirects to an asset host, as github.com does.
        if (request.path.includes("/releases/download/")) return { status: 302, headers: { location: "/asset-blob" } };
        if (request.path === "/asset-blob") return { status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: Buffer.from(archive).toString("base64") } };
        return undefined;
      },
    });
  });
  afterAll(async () => {
    await server.close();
  });
  afterEach(() => {
    status = 200;
  });

  const pinFor = (sha: string, binary = sha256(readFileSync(STUB))): OasdiffPin => ({ ...binaryPinFor(binary), archiveSha256: { ...OASDIFF_PIN.archiveSha256, [PLATFORM]: sha } });

  it("downloads, checks the archive against the pin, unpacks, records the binary's sha256, then serves it from the cache", async () => {
    const root = tempDir();
    const runtime = runtimeFor(root, {}, server.url);
    const pin = pinFor(sha256(archive));
    expect(assetUrl(runtime, PLATFORM, pin)).toBe(`${server.url}/oasdiff/oasdiff/releases/download/v1.38.0/oasdiff_1.38.0_darwin_all.tar.gz`);
    const engine = asOasdiff(await resolveEngine(runtime, { platform: PLATFORM }, pin));
    expect(engine.info.from).toBe("download");
    expect(readFileSync(`${engine.path}.sha256`, "utf8").trim()).toBe(engine.info.sha256);
    expect(sha256(readFileSync(engine.path))).toBe(sha256(readFileSync(STUB)));
    writeFileSync(join(engine.path, "..", "stub.json"), JSON.stringify({ fixtures: FIX }));
    const { base, head } = acme();
    expect(await runOasdiff(engine, base, head, runtime)).toEqual(ACME_ROWS);
    const again = asOasdiff(await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin));
    expect(again.info.from).toBe("cache");
    expect(server.exchanges().map((exchange) => exchange.request.path)).toContain("/asset-blob");
  });

  it("refuses an archive whose sha256 is not the pinned one, and unpacks nothing", async () => {
    const root = tempDir();
    const runtime = runtimeFor(root, {}, server.url);
    const refused = resolveEngine(runtime, { platform: PLATFORM }, pinFor("f".repeat(64)));
    await expect(refused).rejects.toMatchObject({ name: "EngineRefused", code: "checksum" });
    expect(existsSync(cachedBinaryPath(runtime, PLATFORM))).toBe(false);
  });

  it("refuses an archive whose unpacked binary is not the pinned binary, and installs nothing", async () => {
    const root = tempDir();
    const runtime = runtimeFor(root, {}, server.url);
    const refused = resolveEngine(runtime, { platform: PLATFORM }, pinFor(sha256(archive), "e".repeat(64)));
    await expect(refused).rejects.toMatchObject({ name: "EngineRefused", code: "checksum" });
    expect(existsSync(cachedBinaryPath(runtime, PLATFORM))).toBe(false);
  });

  it("falls back to native on a failed download in auto, and refuses when oasdiff is demanded", async () => {
    status = 404;
    const runtime = runtimeFor(tempDir(), {}, server.url);
    const engine = await resolveEngine(runtime, { platform: PLATFORM }, pinFor(sha256(archive)));
    expect(engine.info).toMatchObject({ name: "native", why: "no-binary" });
    await expect(resolveEngine(runtime, { platform: PLATFORM, engine: "oasdiff" }, pinFor(sha256(archive)))).rejects.toMatchObject({ code: "download" });
  });
});

describe("runOasdiff failures", () => {
  it("throws EngineFailed on a non-zero exit and on output that is not a changelog; never falls back in silence", async () => {
    const root = tempDir();
    const runtime = runtimeFor(root);
    const engineAt = (path: string): Extract<ResolvedEngine, { kind: "oasdiff" }> => ({
      kind: "oasdiff",
      path,
      info: { name: "oasdiff", version: "1.38.0", sha256: "x", from: "env", table: "1.38.0" },
    });
    const { base, head } = acme();
    const crashing = stubAt(join(root, "crash"), { exit: 3 });
    const crash = runOasdiff(engineAt(crashing), base, head, runtime);
    await expect(crash).rejects.toBeInstanceOf(EngineFailed);
    await expect(crash).rejects.toMatchObject({ exit: 3, stderrTail: expect.stringContaining("failing on purpose") });
    const garbage = stubAt(join(root, "garbage"), { garbage: true });
    await expect(runOasdiff(engineAt(garbage), base, head, runtime)).rejects.toMatchObject({ name: "EngineFailed", message: expect.stringContaining("not a changelog") });
    const unknown = stubAt(join(root, "unknown"));
    await expect(runOasdiff(engineAt(unknown), base, { text: "openapi: 3.1.0\n", name: "x.yaml" }, runtime)).rejects.toMatchObject({ exit: 1 });
  });
});

// One real download from github.com: LOCKSTEP_LIVE_OASDIFF=1 pnpm vitest run test/change-wire-engine.test.ts
describe.skipIf(process.env.LOCKSTEP_LIVE_OASDIFF !== "1")("live: the pinned release from github.com", () => {
  it("downloads oasdiff 1.38.0 for this platform, checks it, and reproduces the recorded Acme changelog", async () => {
    const root = tempDir();
    const runtime = createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(root, "cache") });
    const engine = asOasdiff(await resolveEngine(runtime, {}));
    expect(engine.info.from).toBe("download");
    const { base, head } = acme();
    const rows = await runOasdiff(engine, base, head, runtime);
    const key = (row: OasdiffRow) => `${row.id} ${row.operation ?? ""} ${row.path ?? ""} ${row.text} ${row.fingerprint ?? ""}`;
    expect(rows.map(key).sort()).toEqual(ACME_ROWS.map(key).sort());
  }, 180_000);
});
