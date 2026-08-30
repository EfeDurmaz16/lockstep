import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { scoreDirectory } from "../src/dx-score.js";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { writeGenerated } from "../src/write.js";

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
    };
    expect(pkg.name).toBeTruthy();
    expect(pkg.version).toBe("0.1.0");
    expect(pkg.type).toBe("module");
    expect(pkg.exports?.["."]?.types).toBe("./sdk.ts");
    expect(pkg.exports?.["."]?.default).toBe("./sdk.ts");
    expect(pkg.types).toBe("./sdk.ts");
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.engines?.node).toBe(">=22");
    expect(files["py.typed"]).toBe("");
    expect(files["pyproject.toml"]).toContain("[build-system]");
    expect(files["pyproject.toml"]).toContain("setuptools");
    expect(files["pyproject.toml"]).toContain('py-modules = ["sdk"]');
    expect(files["pyproject.toml"]).toContain(`name = ${JSON.stringify(pkg.name)}`);
    expect(files["README.md"]).toContain(`from ${JSON.stringify(pkg.name)}`);
    expect(files["README.md"]).toContain(`pnpm add /path/to/${pkg.name}-kit`);
    expect(files["README.md"]).toContain(`python -m pip install /path/to/${pkg.name}-kit`);
    expect(files["README.md"]).not.toMatch(/\btsx\b/i);
    expect(files["README.md"]).toContain("from sdk import");
    expect(files["README.md"]).toContain(`The pip name is \`${pkg.name}\`. The import is \`sdk\`.`);
    expect(files["cli.ts"]).toContain('from "./sdk.ts"');
    // The contract is that every surface reaches the SDK by a relative path inside this
    // folder, not that it uses a static import. Code mode loads the SDK inside its worker,
    // so it names the same path as a URL.
    expect(files["mcp.ts"]).toContain('"./sdk.ts"');
    expect(files["cli.ts"]).not.toContain('from "./sdk.js"');
    expect(files["mcp.ts"]).not.toContain('from "./sdk.js"');
    expect(files["README.md"]).not.toContain('from "./sdk.js"');
  });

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
