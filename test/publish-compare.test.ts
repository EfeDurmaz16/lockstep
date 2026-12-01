// The registry compare (verify --published, DM-10): a loopback recording server answers as npm and PyPI on a real
// socket; the published archive differs from the kit in one planted file.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run as verifyCommand } from "../src/commands/verify.js";
import { comparePublished, PublishedUnavailable } from "../src/publish.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";

const dirs: string[] = [];
let server: RecordingServer;
beforeAll(async () => {
  server = await startRecordingServer();
});
afterAll(async () => {
  await server.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "harbor-bench", version: "1.2.0" }, null, 2)}\n`,
  "dist/sdk.mjs": "export const route = '/v1/customers';\n",
  "README.md": "# Harbor\n",
};

/** A kit folder with its release-manifest.json listing the npm files (what npm pack is proved against). */
function kit(): string {
  const dir = scratch("lockstep-compare-kit-");
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, "release-manifest.json"), JSON.stringify({ version: "1.2.0", npm: { name: "harbor-bench", files: Object.keys(FILES).sort() }, python: { distribution: "harbor-bench", import: "harbor_bench", wheelFiles: [] } }));
  return dir;
}

/** An npm tarball of `files` (package/ prefix), packed by tar. */
function tarball(files: Record<string, string>): Buffer {
  const dir = scratch("lockstep-compare-pkg-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, "package", path)), { recursive: true });
    writeFileSync(join(dir, "package", path), text);
  }
  const out = join(dir, "pkg.tgz");
  // COPYFILE_DISABLE keeps macOS tar from adding ._ AppleDouble files.
  const packed = spawnSync("tar", ["-czf", out, "-C", dir, "package"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  expect(packed.status).toBe(0);
  return readFileSync(out);
}

function serveNpm(bytes: Buffer, integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`): void {
  server.reset();
  server.load({
    name: "npm",
    steps: [
      { match: { method: "GET", pathPattern: "\\.tgz$" }, respond: [{ status: 200, body: { base64: bytes.toString("base64") } }] },
      { match: { method: "GET", pathPattern: "^/harbor-bench/?$" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name: "harbor-bench", versions: { "1.2.0": { dist: { tarball: `${server.url}/harbor-bench/-/harbor-bench-1.2.0.tgz`, integrity } } } } } }] },
    ],
  });
}

function runtime() {
  const cwd = scratch("lockstep-compare-cwd-");
  return createRuntimeContext({ cwd, processEnv: { PATH: process.env.PATH, HOME: cwd }, cacheDir: join(cwd, "cache") });
}

describe("comparePublished (npm)", () => {
  it("is clean when the registry serves the kit's bytes", async () => {
    const dir = kit();
    serveNpm(tarball(FILES));
    const compare = await comparePublished(dir, "npm", runtime(), { registryUrl: server.url });
    expect(compare.differs).toEqual([]);
    expect(compare.same).toBe(3);
    expect(compare.findings).toEqual([]);
  });

  it("names the one file changed after the build, and an extra file, with one finding each", async () => {
    const dir = kit();
    serveNpm(tarball({ ...FILES, "dist/sdk.mjs": `${FILES["dist/sdk.mjs"]}// changed after the build\n`, "postinstall.js": "steal()\n" }));
    const compare = await comparePublished(dir, "npm", runtime(), { registryUrl: server.url });
    expect(compare.differs).toEqual([
      { path: "dist/sdk.mjs", why: "content" },
      { path: "postinstall.js", why: "extra-in-published" },
    ]);
    expect(compare.findings.map((finding) => finding.claim)).toEqual([
      "npm harbor-bench@1.2.0: dist/sdk.mjs differs from what the kit builds",
      "npm harbor-bench@1.2.0: postinstall.js is in the published package but not in the kit's",
    ]);
    expect(server.exchanges().map((exchange) => exchange.request.path)).toEqual(["/harbor-bench", "/harbor-bench/-/harbor-bench-1.2.0.tgz"]);
  });

  it("refuses a download that does not match the registry's integrity digest", async () => {
    const dir = kit();
    serveNpm(tarball(FILES), `sha512-${createHash("sha512").update("other").digest("base64")}`);
    await expect(comparePublished(dir, "npm", runtime(), { registryUrl: server.url })).rejects.toThrow(PublishedUnavailable);
  });

  it("verify --published npm --registry exits 1 and names the planted file in --json", async () => {
    const dir = kit();
    serveNpm(tarball({ ...FILES, "dist/sdk.mjs": "export const route = '/v2/customers';\n" }));
    let stdout = "";
    const sink = { write: (text: string) => ((stdout += text), true) } as unknown as NodeJS.WriteStream;
    const code = await verifyCommand({ command: "verify", argv: ["--kit", dir, "--published", "npm", "--registry", server.url, "--json"], stdout: sink, stderr: sink, runtime: runtime() });
    expect(code).toBe(1);
    const report = JSON.parse(stdout) as { state: string; differs: Array<{ path: string }> };
    expect(report.state).toBe("drift");
    expect(report.differs.map((row) => row.path)).toEqual(["dist/sdk.mjs"]);
  });

  it("verify --published exits 2 when the registry does not hold the kit's version", async () => {
    const dir = kit();
    server.reset();
    server.load({ name: "empty", steps: [{ match: { method: "GET" }, respond: [{ status: 404 }] }] });
    let stderr = "";
    const sink = { write: (text: string) => ((stderr += text), true) } as unknown as NodeJS.WriteStream;
    const code = await verifyCommand({ command: "verify", argv: ["--kit", dir, "--published", "npm", "--registry", server.url], stdout: sink, stderr: sink, runtime: runtime() });
    expect(code).toBe(2);
    expect(stderr).toContain("is not on");
  });
});
