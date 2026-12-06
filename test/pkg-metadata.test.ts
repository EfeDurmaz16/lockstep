import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { scoreDirectory } from "../bench/lab/dx-score.js";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { kitIdentity } from "../src/client/identity.js";
import { graphOfView } from "../src/graph/legacy.js";
import { pythonArgv } from "../src/python-floor.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { verifyPythonWheel } from "../src/publish.js";

const harborPath = resolve("examples/harbor/openapi.yaml");

function harborFiles() {
  const ir = specView(harborPath, readFileSync(harborPath, "utf8"));
  return { ir, files: viewKit(ir).files };
}

/** The import package the kit ships under src/, read from the emitted layout. */
function pythonImportOf(files: Record<string, string>): string {
  const init = Object.keys(files).find((name) => /^src\/[^/]+\/__init__\.py$/.test(name));
  if (!init) throw new Error("kit has no src/<import>/__init__.py");
  return init.split("/")[1] ?? "";
}

function packAndInstall(files: Record<string, string>): { consumer: string; packageName: string; packed: string[] } {
  const kit = mkdtempSync(join(tmpdir(), "lockstep-pack-kit-"));
  const packs = mkdtempSync(join(tmpdir(), "lockstep-packs-"));
  const consumer = mkdtempSync(join(tmpdir(), "lockstep-pack-consumer-"));
  const npmCache = mkdtempSync(join(tmpdir(), "lockstep-npm-cache-"));
  writeGenerated(kit, files);
  const pkg = JSON.parse(files["package.json"] ?? "{}") as { name: string };
  const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", packs], { cwd: kit, encoding: "utf8", env: { ...process.env, npm_config_cache: npmCache } });
  expect(packed.status, packed.stderr).toBe(0);
  const result = JSON.parse(packed.stdout) as Array<{ filename: string; files: Array<{ path: string }> }>;
  const tarball = result[0]?.filename;
  if (!tarball) throw new Error("npm pack did not report a tarball");
  writeFileSync(join(consumer, "package.json"), '{"private":true,"type":"module"}\n');
  const installed = spawnSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--offline", join(packs, tarball)], { cwd: consumer, encoding: "utf8", env: { ...process.env, npm_config_cache: npmCache } });
  expect(installed.status, installed.stderr).toBe(0);
  return { consumer, packageName: pkg.name, packed: (result[0]?.files ?? []).map((row) => row.path).sort() };
}

function runOwnedQuickstart(files: Record<string, string>): SpawnSyncReturns<string> {
  const root = mkdtempSync(join(tmpdir(), "lockstep-owned-quickstart-"));
  writeGenerated(root, files);
  return spawnSync(process.execPath, [join(root, "quickstart.mjs"), "--check"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, LOCKSTEP_TOKEN: "must-not-be-read" },
  });
}

describe("artifact delivery metadata", () => {
  it("emits compiled dual-module npm metadata and a branded Hatchling package", () => {
    const { ir, files } = harborFiles();
    const pkg = JSON.parse(files["package.json"] ?? "{}") as {
      name?: string;
      version?: string;
      type?: string;
      exports?: { "."?: { types?: string; default?: string } };
      types?: string;
      files?: string[];
      sideEffects?: boolean;
      engines?: { node?: string };
      devDependencies?: { "@types/node"?: string; typescript?: string; pyright?: string };
      bin?: Record<string, string>;
    };
    expect(pkg.name).toBeTruthy();
    expect(pkg.version).toBe("0.1.0");
    expect(pkg.type).toBe("module");
    // The root resolves to the compiled module tree's index for import and require alike (the tree is ESM only and
    // Node 22.12, the engines floor, loads it through require(esm)), so the root and every subpath share one class
    // graph. The legacy package had a separate CJS build under a require condition.
    expect(pkg.exports?.["."]).toEqual({ types: "./dist/sdk/index.d.mts", default: "./dist/sdk/index.mjs" });
    expect(pkg.types).toBe("./dist/sdk/index.d.mts");
    expect(pkg.files).not.toContain("sdk.ts");
    expect(pkg.files).not.toContain("sdk.py");
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.engines?.node).toBe(">=22.12");
    expect(pkg.files).toContain("dist");
    expect(pkg.files).not.toContain("sdk");
    expect(pkg.devDependencies).toEqual({ "@types/node": "24.13.3", pyright: "1.1.411", typescript: ts.version });
    // The earlier kits' root entries stay as re-exports of the tree (design-pr6 decision 13); the classes are compiled
    // once, in dist/sdk/**.
    expect(files["dist/sdk/client.mjs"]).toContain("export class");
    expect(files["dist/sdk.d.mts"]).toBe(files["dist/sdk.d.cts"]);
    for (const [name, text] of Object.entries(files)) if (name.startsWith("dist/") && name.endsWith(".d.mts")) expect(text, name).not.toContain("Symbol.species");
    // The CLI and the MCP server ship as bin/ launchers over the kit runtime under agent/ (design-pr7); the legacy CLI
    // compiled to dist/cli.mjs.
    expect(pkg.files).toContain("agent");
    expect(Object.keys(pkg.bin ?? {})).toHaveLength(2);
    for (const bin of Object.values(pkg.bin ?? {})) expect(files[bin.replace(/^\.\//, "")], bin).toMatch(/^#!\/usr\/bin\/env node/);
    expect(files["pyproject.toml"]).toContain('requires = ["hatchling==1.27.0"]');
    expect(files["pyproject.toml"]).toContain('build-backend = "hatchling.build"');
    const pythonImport = pythonImportOf(files);
    expect(files["py.typed"]).toBeUndefined();
    expect(files["sdk/__init__.py"]).toBeUndefined();
    // The package is split into modules; sdk.py re-exports the package (design-pr6 decision 13).
    expect(files[`src/${pythonImport}/__init__.py`]).toContain("from ._client import");
    expect(files[`src/${pythonImport}/_client.py`]).toContain(`class ${clientClassName(ir)}(SyncAPIClient):`);
    expect(files["sdk.py"]).toContain(`from ${pythonImport} import *`);
    expect(files[`src/${pythonImport}/py.typed`]).toBe("");
    expect(files["pyproject.toml"]).toContain(`packages = ["src/${pythonImport}"]`);
    expect(files["pyproject.toml"]).toContain(`name = ${JSON.stringify(pkg.name)}`);
    expect(files["README.md"]).toContain(`from ${pythonImport} import`);
    expect(files["README.md"]).not.toContain("from sdk import");
    expect(files["MAINTAINING.md"]).toContain(`The Python import is \`${pythonImport}\``);
    expect(files["README.md"]).toContain(`from ${JSON.stringify(pkg.name)}`);
    // No publish target is declared, so the README builds this folder (the install plan, design-pr7 5.11), never
    // installs by a guessed registry name.
    expect(files["README.md"]).toContain("<!-- static: install -->\n```bash\nnpm install\nnpm run build\n```");
    expect(files["README.md"]).toContain("install this folder with pip (`pip install .`)");
    expect(files["README.md"]).not.toMatch(new RegExp(`(?:npm|pip) install ${pkg.name}\\b`));
    expect(files["README.md"]).not.toMatch(/\btsx\b/i);
    // Every surface reaches the SDK inside this folder: the CLI by a relative path, the MCP server by the package's
    // own name, which its exports resolve to the same dist/sdk. Neither names the legacy ./sdk.js.
    expect(files["agent/cli.ts"]).toContain('import("../sdk/index.ts")');
    expect(files["agent/mcp-server.ts"]).toContain(`from ${JSON.stringify(pkg.name)}`);
    expect(files["agent/cli.ts"]).not.toContain('from "./sdk.js"');
    expect(files["agent/mcp-server.ts"]).not.toContain('from "./sdk.js"');
    expect(files["README.md"]).not.toContain('from "./sdk.js"');
    expect(files["quickstart.mjs"]).toContain(`from ${JSON.stringify(pkg.name)}`);
    expect(files["quickstart.py"]).toContain("with ");
    expect(files["quickstart_async.py"]).toContain("async with ");
    // The contract MAINTAINING.md names the publish command; its flags and the release manifest are publish's (PR 8).
    expect(files["MAINTAINING.md"]).toContain("`lockstep publish` builds the packages and shows what would upload");
  });

  it("builds a wheel whose typed sdk package is the verified source", () => {
    const { files } = harborFiles();
    const pythonImport = pythonImportOf(files);
    const root = mkdtempSync(join(tmpdir(), "lockstep-wheel-"));
    const dist = join(root, "dist");
    writeGenerated(root, files);
    const build = spawnSync("uv", ["build", "--wheel", "--clear", "--python", "3.9", "--out-dir", dist, root], {
      encoding: "utf8",
    });
    expect(build.status, build.stderr).toBe(0);
    const wheels = readdirSync(dist).filter((name) => name.endsWith(".whl"));
    expect(wheels).toHaveLength(1);
    const wheel = join(dist, wheels[0] ?? "");
    expect(verifyPythonWheel(root, wheel)).toEqual([]);
    expect(verifyPythonWheel(root, wheel, { command: "/definitely/missing/python", args: [] })).toEqual([
      expect.stringMatching(/could not inspect .*ENOENT/),
    ]);
    // A member the source gate never verified (an extension module that shadows _constants.py,
    // a stub that changes the types buyers see) is refused even though every .py matches.
    const tampered = join(dist, "tampered.whl");
    const append = spawnSync("python3", ["-I", "-c", [
      "import shutil, sys, zipfile",
      "shutil.copy(sys.argv[1], sys.argv[2])",
      "with zipfile.ZipFile(sys.argv[2], 'a') as wheel:",
      "    wheel.writestr(sys.argv[3] + '/_constants.cpython-313-darwin.so', b'x')",
      "    wheel.writestr(sys.argv[3] + '/_client.pyi', 'x: int')",
    ].join("\n"), wheel, tampered, pythonImport], { encoding: "utf8" });
    expect(append.status, append.stderr).toBe(0);
    expect(verifyPythonWheel(root, tampered)).toEqual([
      expect.stringMatching(new RegExp(`contains ${pythonImport}/_constants\\.cpython-313-darwin\\.so, which is not a verified package source file`)),
      expect.stringMatching(new RegExp(`contains ${pythonImport}/_client\\.pyi, which is not a verified package source file`)),
    ]);
    const imported = spawnSync(
      "uv",
      [
        "run",
        "--isolated",
        "--no-project",
        "--python",
        "3.9",
        "--with",
        wheel,
        "python",
        "-I",
        "-c",
        `import importlib.resources, ${pythonImport}; print(importlib.resources.files(${JSON.stringify(pythonImport)}).joinpath('py.typed').is_file(), ${pythonImport}.__file__)`,
      ],
      { encoding: "utf8" },
    );
    expect(imported.status, imported.stderr).toBe(0);
    expect(imported.stdout).toMatch(new RegExp(`^True .*${pythonImport}/__init__\\.py`, "m"));
  }, 60_000);

  it("passes PKG-01 through PKG-08 on a generated Harbor kit", () => {
    const { files } = harborFiles();
    const root = mkdtempSync(join(tmpdir(), "lockstep-pkg-"));
    writeGenerated(root, files);
    const pkg = scoreDirectory(root, { house: true }).results.filter((row) => row.id.startsWith("PKG-"));
    expect(pkg.map((row) => row.id).sort()).toEqual(["PKG-01", "PKG-02", "PKG-03", "PKG-04", "PKG-05", "PKG-06", "PKG-07", "PKG-08"]);
    expect(pkg.filter((row) => row.status !== "pass").map((row) => `${row.id} ${row.status} ${row.detail}`)).toEqual([]);
    // The native root is one entry that import and require(esm) both load (design-pr6); the legacy kit had two builds.
    expect(pkg.find((row) => row.id === "PKG-01")?.detail).toBe("compiled ESM module tree, loaded by import and require(esm)");
  });

  it("scores PKG-05 only from the py.typed inside the declared import package", () => {
    const { files } = harborFiles();
    const pythonImport = pythonImportOf(files);
    const root = mkdtempSync(join(tmpdir(), "lockstep-pkg-pytyped-"));
    writeGenerated(root, files);
    expect(scoreDirectory(root, { house: true }).results.find((row) => row.id === "PKG-05")).toMatchObject({ status: "pass", detail: `src/${pythonImport}/py.typed` });
    const stray = mkdtempSync(join(tmpdir(), "lockstep-pkg-stray-"));
    delete files[`src/${pythonImport}/py.typed`];
    files["py.typed"] = "";
    writeGenerated(stray, files);
    expect(scoreDirectory(stray, { house: true }).results.find((row) => row.id === "PKG-05")).toMatchObject({ status: "fail" });
  });

  it("rejects a source-only root export", () => {
    const { files } = harborFiles();
    const root = mkdtempSync(join(tmpdir(), "lockstep-pkg-source-"));
    const pkg = JSON.parse(files["package.json"] ?? "{}") as { exports: Record<string, unknown> };
    pkg.exports["."] = { types: "./sdk.ts", default: "./sdk.ts" };
    files["package.json"] = `${JSON.stringify(pkg, null, 2)}\n`;
    writeGenerated(root, files);
    expect(scoreDirectory(root, { house: true }).results.find((row) => row.id === "PKG-01")).toMatchObject({
      status: "fail",
      detail: "kit ESM exports must point at compiled SDK artifacts",
    });
  });

  it("packs only the allowlist and supports installed ESM, CJS, subpaths, and strict types", () => {
    const { ir, files } = harborFiles();
    const { consumer, packageName, packed } = packAndInstall(files);
    expect(packed).toEqual(expect.arrayContaining(["dist/sdk.mjs", "dist/sdk.cjs", "dist/sdk.d.mts", "dist/sdk.d.cts", "quickstart.mjs", "tests/smoke.mjs"]));
    for (const forbidden of ["sdk.ts", "sdk.py", "quickstart.py", "quickstart_async.py", "tests/smoke.py", "openapi.yaml", "ir.json", "lockstep.yaml"]) expect(packed).not.toContain(forbidden);
    expect(packed.some((path) => path.startsWith("skills/") || path.startsWith("ci/"))).toBe(false);
    const cls = clientClassName(ir);
    // The root and a subpath resolve to one class graph. The legacy ./cli and ./mcp exports are gone: the CLI and the
    // MCP server are the package's bins (design-pr7 section 1 item 12), run below from the install.
    const esm = spawnSync(process.execPath, ["--input-type=module", "-e", `import { ${cls} } from ${JSON.stringify(packageName)}; const core = await import(${JSON.stringify(`${packageName}/core`)}); const orders = await import(${JSON.stringify(`${packageName}/resources/orders`)}); console.log(JSON.stringify([typeof ${cls}, Object.keys(core).length > 0, Object.keys(orders).length > 0]));`], { cwd: consumer, encoding: "utf8" });
    expect(esm.status, esm.stderr).toBe(0);
    expect(esm.stdout.trim()).toBe('["function",true,true]');
    const installedPkg = JSON.parse(readFileSync(join(consumer, "node_modules", ...packageName.split("/"), "package.json"), "utf8")) as { bin: Record<string, string> };
    for (const bin of Object.keys(installedPkg.bin)) {
      const help = spawnSync(join(consumer, "node_modules", ".bin", bin), ["--help"], { cwd: consumer, encoding: "utf8" });
      expect(help.status, `${bin}: ${help.stderr}`).toBe(0);
      expect(`${help.stdout}${help.stderr}`, bin).toContain(bin.endsWith("-mcp") ? "--toolsets" : "Groups and commands:");
    }
    const cjs = spawnSync(process.execPath, ["-e", `const { ${cls} } = require(${JSON.stringify(packageName)}); console.log(typeof ${cls});`], { cwd: consumer, encoding: "utf8" });
    expect(cjs.status, cjs.stderr).toBe(0);
    expect(cjs.stdout.trim()).toBe("function");
    const packageRoot = join(consumer, "node_modules", ...packageName.split("/"));
    const quickstart = spawnSync(process.execPath, [join(packageRoot, "quickstart.mjs"), "--check"], { cwd: consumer, encoding: "utf8", env: { ...process.env, LOCKSTEP_TOKEN: "must-not-be-read" } });
    expect(quickstart.status, quickstart.stderr).toBe(0);
    expect(() => JSON.parse(quickstart.stdout)).not.toThrow();
    writeFileSync(join(consumer, "consumer.mts"), `import { ${cls} } from ${JSON.stringify(packageName)};\nconst client = new ${cls}({ baseUrl: "http://127.0.0.1:1" });\nvoid client.customers.list();\n`);
    writeFileSync(join(consumer, "consumer.cts"), `import { ${cls} } from ${JSON.stringify(packageName)};\nconst client = new ${cls}({ baseUrl: "http://127.0.0.1:1" });\nvoid client.customers.list();\n`);
    expect(strictTypeErrors(consumer, ["consumer.mts", "consumer.cts"])).toEqual([]);
  }, 30_000);

  it("honors independent Python identities so two generated SDKs coexist", () => {
    const text = readFileSync(harborPath, "utf8");
    const a = specView(harborPath, text);
    const b = { ...specView(harborPath, text), name: "Second Harbor" };
    const root = mkdtempSync(join(tmpdir(), "lockstep-py-coexist-"));
    writeGenerated(root, viewKit(a, { publish: { pypi: { distribution: "harbor-one", import: "harbor_one" } } }).files);
    writeGenerated(root, viewKit(b, { publish: { pypi: { distribution: "harbor-two", import: "harbor_two" } } }).files);
    mkdirSync(join(root, "consumer"));
    const python = pythonArgv();
    const result = spawnSync(python.command, [...python.args, "-c", `from harbor_one import ${clientClassName(a)}\nfrom harbor_two import ${clientClassName(b)}\nprint(${clientClassName(a)}.__name__ + ":" + ${clientClassName(b)}.__name__)`], {
      cwd: join(root, "consumer"), encoding: "utf8", env: { ...process.env, UV_CACHE_DIR: process.env.UV_CACHE_DIR ?? "/tmp/lockstep-uv-cache", PYTHONPATH: join(root, "src") },
    });
    expect(result.status, String(result.stderr)).toBe(0);
    expect(result.stdout.trim()).toBe(`${clientClassName(a)}:${clientClassName(b)}`);
  });

  it("uses fixed non-secret structural credentials for AND-auth quickstart checks", () => {
    const { ir } = harborFiles();
    const both = structuredClone(ir);
    both.auth = "basic";
    both.authScheme = { kind: "basic", in: "header", name: "Authorization", scheme: "basic" };
    both.authSchemes = {
      Basic: { kind: "basic", in: "header", name: "Authorization", scheme: "basic" },
      Key: { kind: "apiKey", in: "header", name: "X-API-Key" },
    };
    both.authRequirements = [{ schemes: [{ name: "Basic", scopes: [] }, { name: "Key", scopes: [] }] }];
    for (const resource of both.resources) for (const operation of resource.operations) operation.authRequirements = both.authRequirements;
    const files = viewKit(both).files;
    // The native clients read every scheme from the kit's env names (design-pr6 5.3), so check mode puts fixed,
    // non-secret structural values there: the primary variable carries Basic as user:pass, the AND scheme its own.
    // The legacy quickstarts passed an auth table to the constructor instead.
    const identity = kitIdentity(graphOfView(both));
    const checkEnv = { [identity.credentialEnv]: "lockstep-check:", [identity.extraCredentialEnv.Key!]: "lockstep-check" };
    expect(Object.keys(checkEnv)).toHaveLength(2);
    expect(files["quickstart.mjs"]).toContain(JSON.stringify(checkEnv));
    expect(files["quickstart.py"]).toContain(JSON.stringify(checkEnv));
    const result = runOwnedQuickstart(files);
    expect(result.status, String(result.stderr)).toBe(0);
  });

  it("uses a fixed non-secret token for legacy IR quickstart checks", () => {
    const { ir } = harborFiles();
    const legacy = structuredClone(ir);
    legacy.auth = "bearer";
    legacy.authScheme = { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" };
    delete legacy.authSchemes;
    delete legacy.authRequirements;
    for (const resource of legacy.resources) for (const operation of resource.operations) delete operation.authRequirements;
    const files = viewKit(legacy).files;
    expect(files["quickstart.mjs"]).toContain('"lockstep-check"');
    expect(files["quickstart.py"]).toContain('"lockstep-check"');
    const result = runOwnedQuickstart(files);
    expect(result.status, String(result.stderr)).toBe(0);
  });
});
