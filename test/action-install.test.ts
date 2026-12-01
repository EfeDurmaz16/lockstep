import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { packageTreeDigest } from "../src/generator-identity.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";

/**
 * action/resolve.mjs is the install step every rendered workflow runs. It reads the kit's recorded generator,
 * fetches that version from a registry (here a loopback recording server on a real socket) or takes the tarball
 * input, and refuses a tree the kit does not record. Each case runs under `env -i` with only node on PATH.
 * The package is a small stand-in named lockstep (package.json, dist/src, bin), so the cases run offline; the
 * real packed tree runs through scripts/action-pin-parity.mjs.
 */

const RESOLVE = resolve("action/resolve.mjs");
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

interface Pack {
  tarball: string;
  bytes: Buffer;
  tree: string;
}

/** A package named `name` at `version`: package.json, one dist/src file, and a bin that prints the version. */
function pack(version: string, options: { name?: string; body?: string; contract?: number } = {}): Pack {
  const dir = scratch("lockstep-action-pkg-");
  const pkg = join(dir, "pkg");
  mkdirSync(join(pkg, "dist", "src"), { recursive: true });
  mkdirSync(join(pkg, "bin"));
  writeFileSync(join(pkg, "package.json"), `${JSON.stringify({ name: options.name ?? "lockstep", version, bin: { lockstep: "./bin/lockstep.mjs" }, files: ["bin", "dist/src"] }, null, 2)}\n`);
  writeFileSync(join(pkg, "dist", "src", "cli.js"), options.body ?? "export const cli = 1;\n");
  writeFileSync(join(pkg, "dist", "src", "generator-identity.js"), `export const GENERATOR_CONTRACT = ${options.contract ?? 2};\n`);
  writeFileSync(join(pkg, "bin", "lockstep.mjs"), `#!/usr/bin/env node\nif (process.argv[2] === "--version") console.log(${JSON.stringify(version)});\nelse { console.log("lockstep " + process.argv.slice(2).join(" ")); }\n`);
  const tree = packageTreeDigest(pkg);
  const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--pack-destination", dir], { cwd: pkg, encoding: "utf8" });
  expect(packed.status, packed.stderr).toBe(0);
  const tarball = join(dir, `${(options.name ?? "lockstep").replace(/^@/, "").replace("/", "-")}-${version}.tgz`);
  return { tarball, bytes: readFileSync(tarball), tree };
}

/** A kit folder whose artifact-manifest.json records `generator`. */
function kit(generator: Record<string, unknown>, format = 2): string {
  const dir = scratch("lockstep-action-kit-");
  writeFileSync(join(dir, "artifact-manifest.json"), JSON.stringify({ format, generator, files: [] }));
  return dir;
}

function serve(releases: Array<{ version: string; bytes: Buffer }>, name = "lockstep"): void {
  server.reset();
  const versions = Object.fromEntries(releases.map((release, index) => [release.version, { name, version: release.version, dist: { tarball: `${server.url}/${name}/-/r${index}.tgz`, integrity: `sha512-${createHash("sha512").update(release.bytes).digest("base64")}` } }]));
  server.load({
    name: "npm",
    steps: [
      ...releases.map((release, index) => ({ match: { method: "GET", pathPattern: `/-/r${index}\\.tgz$` }, respond: [{ status: 200, body: { base64: release.bytes.toString("base64") } }] })),
      { match: { method: "GET", pathPattern: `^/${name}/?$` }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name, versions } } }] },
    ],
  });
}

interface Install {
  code: number;
  output: string;
  path: string;
  outputs: string;
}

function install(cwd: string, env: Record<string, string> = {}): Promise<Install> {
  const temp = scratch("lockstep-install-");
  const bin = join(temp, "node-bin");
  mkdirSync(bin);
  for (const tool of ["node", "npm", "npx"]) {
    const source = join(dirname(process.execPath), tool);
    if (existsSync(source)) symlinkSync(realpathSync(source), join(bin, tool));
  }
  const githubPath = join(temp, "github_path");
  const githubOutput = join(temp, "github_output");
  writeFileSync(githubPath, "");
  writeFileSync(githubOutput, "");
  mkdirSync(join(temp, "home"));
  const vars: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: join(temp, "home"),
    RUNNER_TEMP: temp,
    GITHUB_PATH: githubPath,
    GITHUB_OUTPUT: githubOutput,
    npm_config_cache: join(temp, "npm-cache"),
    npm_config_offline: "true",
    LOCKSTEP_INPUT_REGISTRY: server.url,
    ...env,
  };
  return new Promise((done) => {
    const child = spawn("/usr/bin/env", ["-i", ...Object.entries(vars).map(([key, value]) => `${key}=${value}`), process.execPath, RESOLVE], { cwd });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code: code ?? 1, output, path: readFileSync(githubPath, "utf8"), outputs: readFileSync(githubOutput, "utf8") }));
  });
}

describe("action/resolve.mjs from the registry", () => {
  it("installs the version the kit records, not the registry's latest, and puts it on PATH", async () => {
    const a = pack("1.0.0");
    const b = pack("1.1.0", { body: "export const cli = 2;\n" });
    serve([{ version: "1.0.0", bytes: a.bytes }, { version: "1.1.0", bytes: b.bytes }]);
    const dir = kit({ name: "lockstep", version: "1.0.0", contract: 2, tree: a.tree, commit: "a".repeat(40) });
    const result = await install(dir);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`Installed Lockstep 1.0.0 from ${server.url} (integrity sha512 checked): generator tree ${a.tree} matches the kit's record`);
    expect(result.outputs).toContain(`version=1.0.0\ncommit=${"a".repeat(40)}`);
    const wrapper = join(result.path.trim(), "lockstep");
    expect(spawnSync(wrapper, ["--version"], { encoding: "utf8", env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } }).stdout.trim()).toBe("1.0.0");
    expect(server.exchanges().map((exchange) => exchange.request.path)).toEqual(["/lockstep", "/lockstep/-/r0.tgz"]);
  }, 60_000);

  it("refuses a tarball whose tree differs from the record, with one line naming both digests", async () => {
    const recorded = pack("1.0.0");
    const other = pack("1.0.0", { body: "export const cli = 'changed after the build';\n" });
    serve([{ version: "1.0.0", bytes: other.bytes }]);
    const result = await install(kit({ name: "lockstep", version: "1.0.0", contract: 2, tree: recorded.tree }));
    expect(result.code).toBe(1);
    const lines = result.output.split("\n").filter((line) => line.includes("::error"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`has generator tree ${other.tree}, but the kit records ${recorded.tree}`);
    expect(result.path).toBe("");
  }, 60_000);

  it("refuses a recorded version below the action's minimum contract, read from the package itself", async () => {
    const old = pack("0.9.0", { contract: 1 });
    serve([{ version: "0.9.0", bytes: old.bytes }]);
    const result = await install(kit({ name: "lockstep", version: "0.9.0", contract: 1, tree: old.tree }));
    expect(result.code).toBe(1);
    expect(result.output).toContain("lockstep@0.9.0 declares generator contract 1, below this action's minimum 2");
    expect(result.path).toBe("");
  }, 60_000);

  it("refuses a record whose contract is not the one the build it names declares", async () => {
    const a = pack("1.0.0", { contract: 2 });
    serve([{ version: "1.0.0", bytes: a.bytes }]);
    const result = await install(kit({ name: "lockstep", version: "1.0.0", contract: 7, tree: a.tree }));
    expect(result.code).toBe(1);
    expect(result.output).toContain("the kit's record says generator contract 7, but lockstep@1.0.0, whose tree the record names, declares 2; the record was edited");
  }, 60_000);

  it("refuses a download that does not match the registry's integrity digest", async () => {
    const a = pack("1.0.0");
    server.reset();
    server.load({
      name: "npm",
      steps: [
        { match: { method: "GET", pathPattern: "\\.tgz$" }, respond: [{ status: 200, body: { base64: a.bytes.toString("base64") } }] },
        { match: { method: "GET", pathPattern: "^/lockstep/?$" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { versions: { "1.0.0": { dist: { tarball: `${server.url}/lockstep/-/x.tgz`, integrity: `sha512-${createHash("sha512").update("other").digest("base64")}` } } } } } }] },
      ],
    });
    const result = await install(kit({ name: "lockstep", version: "1.0.0", contract: 2, tree: a.tree }));
    expect(result.code).toBe(1);
    expect(result.output).toContain("tarball does not match the registry's integrity digest");
  }, 60_000);

  it("refuses a kit version the registry does not hold, and a format 1 record with no tree", async () => {
    serve([]);
    const missing = await install(kit({ name: "lockstep", version: "9.9.9", contract: 2, tree: `sha256:${"0".repeat(64)}` }));
    expect(missing.code).toBe(1);
    expect(missing.output).toContain("lockstep@9.9.9, the generator the kit records, is not on");
    const old = await install(kit({ name: "lockstep", version: "0.2.0" }, 1));
    expect(old.code).toBe(1);
    expect(old.output).toContain("records no generator tree");
  }, 60_000);

  it("finds the kit under generate.out when the working directory holds lockstep.yaml", async () => {
    const a = pack("1.0.0");
    serve([{ version: "1.0.0", bytes: a.bytes }]);
    const repo = scratch("lockstep-action-repo-");
    writeFileSync(join(repo, "lockstep.yaml"), "api:\n  spec: ./openapi.yaml\ngenerate:\n  out: ./sdk # the kit\n");
    mkdirSync(join(repo, "sdk"));
    writeFileSync(join(repo, "sdk", "artifact-manifest.json"), JSON.stringify({ format: 2, generator: { name: "lockstep", version: "1.0.0", contract: 2, tree: a.tree }, files: [] }));
    const result = await install(repo);
    expect(result.code, result.output).toBe(0);
  }, 60_000);
});

describe("action/resolve.mjs where no kit is committed", () => {
  it("for a job that runs no gate: refuses a registry with no latest tag, and installs the version input, saying it is unpinned", async () => {
    const a = pack("1.0.0");
    const b = pack("1.1.0", { body: "export const cli = 2;\n" });
    serve([{ version: "1.0.0", bytes: a.bytes }, { version: "1.1.0", bytes: b.bytes }]);
    const empty = scratch("lockstep-action-nokit-");
    const result = await install(empty, { LOCKSTEP_INPUT_VERIFY: "false", LOCKSTEP_INPUT_CHECK: "false" });
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("lockstep has no latest version on");
    const tagged = await install(empty, { LOCKSTEP_INPUT_VERIFY: "false", LOCKSTEP_INPUT_CHECK: "false", LOCKSTEP_INPUT_VERSION: "1.1.0" });
    expect(tagged.code, tagged.output).toBe(0);
    expect(tagged.output).toContain("no kit here records a generator; installing lockstep@1.1.0");
  }, 60_000);

  it("refuses when a gate runs and no kit records a generator", async () => {
    const result = await install(scratch("lockstep-action-nokit-gate-"));
    expect(result.code).toBe(1);
    expect(result.output).toContain("no artifact-manifest.json in");
  });
});

describe("action/resolve.mjs tarball input", () => {
  const recorded = { name: "lockstep", version: "1.0.0", contract: 2, tree: `sha256:${"0".repeat(64)}` };

  it("refuses a URL that is not https", async () => {
    const result = await install(kit(recorded), { LOCKSTEP_INPUT_TARBALL: "http://example.invalid/lockstep.tgz", LOCKSTEP_INPUT_TARBALL_SHA256: "a".repeat(64) });
    expect(result.code).toBe(1);
    expect(result.output).toContain("::error title=Lockstep install::tarball must be a workspace path or an https URL");
    expect(result.path).toBe("");
  });

  it("refuses an https URL without its SHA-256", async () => {
    const result = await install(kit(recorded), { LOCKSTEP_INPUT_TARBALL: "https://example.invalid/lockstep.tgz" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("tarball-sha256 is required when tarball is a URL");
  });

  it("refuses a SHA-256 that is not 64 lowercase hex characters", async () => {
    const result = await install(kit(recorded), { LOCKSTEP_INPUT_TARBALL: "lockstep.tgz", LOCKSTEP_INPUT_TARBALL_SHA256: "ABC" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("tarball-sha256 must be 64 lowercase hex characters");
  });

  it("refuses a workspace tarball whose SHA-256 does not match, before installing it", async () => {
    const dir = kit(recorded);
    writeFileSync(join(dir, "lockstep.tgz"), "not the tarball you pinned\n");
    const result = await install(dir, { LOCKSTEP_INPUT_TARBALL: "lockstep.tgz", LOCKSTEP_INPUT_TARBALL_SHA256: "0".repeat(64) });
    expect(result.code).toBe(1);
    expect(result.output).toContain(`tarball SHA-256 is ${createHash("sha256").update("not the tarball you pinned\n").digest("hex")}, expected ${"0".repeat(64)}`);
    expect(result.path).toBe("");
  });

  it("refuses a tarball that does not hold the lockstep package", async () => {
    const other = pack("1.0.0", { name: "not-lockstep" });
    const result = await install(kit(recorded), { LOCKSTEP_INPUT_TARBALL: other.tarball });
    expect(result.code).toBe(1);
    expect(result.output).toContain("the tarball holds not-lockstep, not lockstep");
  }, 60_000);

  it("installs a workspace tarball whose tree the kit records", async () => {
    const a = pack("1.0.0");
    const result = await install(kit({ ...recorded, tree: a.tree }), { LOCKSTEP_INPUT_TARBALL: a.tarball, LOCKSTEP_INPUT_TARBALL_SHA256: createHash("sha256").update(a.bytes).digest("hex") });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("(sha256 checked): generator tree");
  }, 60_000);

  it("rejects a gate input that is not exactly true or false", async () => {
    const result = await install(kit(recorded), { LOCKSTEP_INPUT_VERIFY: "1" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("input verify must be exactly true or false, got '1'");
  });
});
