import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { scoreDirectory } from "../src/dx-score.js";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { writeGenerated } from "../src/write.js";
import { verifyPythonWheel } from "../src/publish.js";

const harborPath = resolve("examples/harbor/openapi.yaml");

describe("W8 package metadata", () => {
  it("emits package.json, py.typed, and a buildable pyproject", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const files = generateSurfaces(ir).files;
    const pkg = JSON.parse(files["package.json"] ?? "{}") as {
      name?: string;
      version?: string;
      type?: string;
      exports?: { "."?: { types?: string; default?: string } };
      types?: string;
      sideEffects?: boolean;
      engines?: { node?: string };
      files?: string[];
    };
    expect(pkg.name).toBeTruthy();
    expect(pkg.version).toBe("0.1.0");
    expect(pkg.type).toBe("module");
    expect(pkg.exports?.["."]?.types).toBe("./sdk.ts");
    expect(pkg.exports?.["."]?.default).toBe("./sdk.ts");
    expect(pkg.types).toBe("./sdk.ts");
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.engines?.node).toBe(">=22.18.0 <23 || >=23.6.0");
    expect(pkg.files).toContain("sdk");
    expect(files["py.typed"]).toBeUndefined();
    expect(files["sdk/py.typed"]).toBe("");
    expect(files["sdk/__init__.py"]).toBe(files["sdk.py"]);
    expect(files["pyproject.toml"]).toContain("[build-system]");
    expect(files["pyproject.toml"]).toContain("setuptools");
    expect(files["pyproject.toml"]).toContain('packages = ["sdk"]');
    expect(files["pyproject.toml"]).toContain('[tool.setuptools.package-data]\nsdk = ["py.typed"]');
    expect(files["pyproject.toml"]).toContain(`name = ${JSON.stringify(pkg.name)}`);
    expect(files["README.md"]).toContain(`from ${JSON.stringify(pkg.name)}`);
    expect(files["README.md"]).toContain(`pnpm add /path/to/${pkg.name}-kit`);
    expect(files["README.md"]).toContain(`python -m pip install /path/to/${pkg.name}-kit`);
    expect(files["README.md"]).not.toMatch(/\btsx\b/i);
    expect(files["README.md"]).toContain("from sdk import");
    expect(files["README.md"]).toContain(`The npm name is \`${pkg.name}\`. The pip name is \`${pkg.name}\`. The Python import is \`sdk\`.`);
    expect(files["cli.ts"]).toContain('from "./sdk.ts"');
    // The contract is that every surface reaches the SDK by a relative path inside this
    // folder, not that it uses a static import. Code mode loads the SDK inside its worker,
    // so it names the same path as a URL.
    expect(files["mcp.ts"]).toContain('"./sdk.ts"');
    expect(files["cli.ts"]).not.toContain('from "./sdk.js"');
    expect(files["mcp.ts"]).not.toContain('from "./sdk.js"');
    expect(files["README.md"]).not.toContain('from "./sdk.js"');
  });

  it("builds a wheel whose typed sdk package is the verified source", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const root = mkdtempSync(join(tmpdir(), "lockstep-wheel-"));
    const dist = join(root, "dist");
    writeGenerated(root, generateSurfaces(ir).files);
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
        "import importlib.resources, sdk; print(importlib.resources.files('sdk').joinpath('py.typed').is_file(), sdk.__file__)",
      ],
      { encoding: "utf8" },
    );
    expect(imported.status, imported.stderr).toBe(0);
    expect(imported.stdout).toMatch(/^True .*sdk\/__init__\.py/m);
  }, 60_000);

  it("passes PKG-01 through PKG-08 on a generated Harbor kit", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const root = mkdtempSync(join(tmpdir(), "lockstep-pkg-"));
    writeGenerated(root, generateSurfaces(ir).files);
    const report = scoreDirectory(root, { house: true });
    const pkg = report.results.filter((row) => row.id.startsWith("PKG-"));
    expect(pkg.map((row) => row.id).sort()).toEqual([
      "PKG-01",
      "PKG-02",
      "PKG-03",
      "PKG-04",
      "PKG-05",
      "PKG-06",
      "PKG-07",
      "PKG-08",
    ]);
    expect(pkg.filter((row) => row.status !== "pass").map((row) => `${row.id} ${row.status} ${row.detail}`)).toEqual([]);
    expect(pkg.find((row) => row.id === "PKG-01")?.detail).toBe("exports default and types are ./sdk.ts");
  });

  it("fails PKG-01 when a kit exports compiled js", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const root = mkdtempSync(join(tmpdir(), "lockstep-pkg-js-"));
    const files = generateSurfaces(ir).files;
    const pkg = JSON.parse(files["package.json"] ?? "{}") as {
      exports?: { "."?: { types?: string; default?: string } };
      types?: string;
    };
    pkg.exports = { ".": { types: "./sdk.js", default: "./sdk.js" } };
    pkg.types = "./sdk.js";
    files["package.json"] = `${JSON.stringify(pkg, null, 2)}\n`;
    writeGenerated(root, files);
    const report = scoreDirectory(root, { house: true });
    expect(report.results.find((row) => row.id === "PKG-01")).toMatchObject({
      status: "fail",
      detail: "kit exports must point at ./sdk.ts",
    });
  });

  it("emits a constructor Node can import from sdk.ts", () => {
    const ir = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
    const root = mkdtempSync(join(tmpdir(), "lockstep-strip-"));
    writeGenerated(root, generateSurfaces(ir).files);
    const sdk = readFileSync(join(root, "sdk.ts"), "utf8");
    expect(sdk).not.toMatch(/constructor\(private readonly options/);
    expect(sdk).toContain("this.options = options");
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      exports?: { "."?: { types?: string; default?: string } };
    };
    const entry = pkg.exports?.["."]?.default;
    expect(entry).toBe("./sdk.ts");
    if (entry !== "./sdk.ts") throw new Error("expected ./sdk.ts export");
    const cls = clientClassName(ir);
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `import { ${cls} } from ${JSON.stringify(pathToFileURL(join(root, entry.replace(/^\.\//, ""))).href)}; console.log(typeof ${cls})`],
      { encoding: "utf8" },
    );
    expect(result.stderr, result.stderr).not.toMatch(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX/);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("function");
  });
});
