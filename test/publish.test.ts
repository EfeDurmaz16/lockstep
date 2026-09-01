import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces, kitVersion } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { publishGate, runPublish } from "../src/publish.js";

const SPEC = (version: string) =>
  JSON.stringify({
    openapi: "3.0.3", info: { title: "P", version }, servers: [{ url: "https://p.example" }],
    paths: { "/x": { get: { operationId: "getX", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } } },
  });

describe("the published version comes from the spec, never a placeholder", () => {
  it("uses the spec version when it is semver, else 0.1.0, and the override wins", () => {
    expect(kitVersion(parseOpenApi("a", SPEC("1.2.3")))).toBe("1.2.3");
    expect(kitVersion(parseOpenApi("b", SPEC("2026-07-29.dahlia")))).toBe("0.1.0");
    expect(kitVersion(parseOpenApi("c", SPEC("1.2.3")), "9.9.9")).toBe("9.9.9");
  });

  it("stamps version and license into both manifests", () => {
    const files = generateSurfaces(parseOpenApi("d", SPEC("1.2.3")), {
      sanitizeIds: true,
      publish: { license: "MIT" },
    }).files;
    const pkg = JSON.parse(files["package.json"]!) as { version: string; license?: string };
    expect(pkg.version).toBe("1.2.3");
    expect(pkg.license).toBe("MIT");
    expect(files["pyproject.toml"]).toContain('version = "1.2.3"');
    expect(files["pyproject.toml"]).toContain('license = { text = "MIT" }');
  });
});

describe("publish fails closed", () => {
  it("builds only the Python wheel that the publication gate verifies", () => {
    const report = runPublish(mkdtempSync(join(tmpdir(), "empty-pub-")), {
      npm: false,
      pypi: true,
      live: false,
    });
    expect(report.ok).toBe(false);
    expect(report.targets).toHaveLength(1);
    expect(report.targets[0]?.command).toEqual(["python3", "-m", "build", "--wheel"]);
  });

  it("does not upload npm when Python artifact preparation fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "staged-pub-"));
    writeGenerated(dir, generateSurfaces(parseOpenApi("staged", SPEC("1.0.0")), { sanitizeIds: true }).files);
    const commands: string[][] = [];
    const report = runPublish(dir, { npm: true, pypi: true, live: true }, (command) => {
      commands.push(command);
      return command[0] === "npm"
        ? { ok: true, detail: "npm dry run passed" }
        : { ok: false, detail: "the build module is missing" };
    });
    expect(report.ok).toBe(false);
    expect(commands).toEqual([
      ["npm", "publish", "--dry-run"],
      ["python3", "-m", "build", "--wheel"],
    ]);
    expect(report.lines).toContain("upload skipped: every requested artifact must pass preparation first.");
  });

  it("stages both registries and stops later uploads after the first registry failure", () => {
    const dir = mkdtempSync(join(tmpdir(), "ordered-pub-"));
    writeGenerated(dir, generateSurfaces(parseOpenApi("ordered", SPEC("1.0.0")), { sanitizeIds: true }).files);
    const commands: string[][] = [];
    const report = runPublish(dir, { npm: true, pypi: true, live: true }, (command, cwd) => {
      commands.push(command);
      if (command[0] === "python3" && command.includes("build")) {
        const built = spawnSync(
          "uv",
          ["build", "--wheel", "--clear", "--python", "3.9", "--out-dir", join(cwd, "dist"), cwd],
          { encoding: "utf8" },
        );
        return { ok: built.status === 0, detail: built.stderr || built.stdout };
      }
      if (command[0] === "npm" && command.includes("--dry-run")) return { ok: true, detail: "npm dry run passed" };
      if (command[0] === "npm") return { ok: false, detail: "npm upload failed" };
      throw new Error(`unexpected command: ${command.join(" ")}`);
    });
    expect(report.ok).toBe(false);
    expect(commands.slice(0, 3)).toEqual([
      ["npm", "publish", "--dry-run"],
      ["python3", "-m", "build", "--wheel"],
      ["npm", "publish"],
    ]);
    expect(commands.some((command) => command.includes("twine"))).toBe(false);
    expect(report.lines).toContain("SKIPPED  pypi upload  (upload skipped after an earlier registry failure)");
  }, 60_000);

  it("refuses a kit that does not strict-compile", () => {
    const files = generateSurfaces(parseOpenApi("e", SPEC("1.0.0")), { sanitizeIds: true }).files;
    files["sdk.ts"] = `${files["sdk.ts"]}\nconst _poison: number = "no";\n`;
    const dir = mkdtempSync(join(tmpdir(), "pub-"));
    writeGenerated(dir, files);
    const problems = publishGate(dir);
    expect(problems.some((line) => line.includes("does not strict-compile"))).toBe(true);
  });

  it("refuses the 0.0.0 placeholder and a missing kit", () => {
    const files = generateSurfaces(parseOpenApi("f", SPEC("2026-07-29.dahlia")), { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "pub-"));
    const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
    pkg.version = "0.0.0";
    files["package.json"] = JSON.stringify(pkg);
    writeGenerated(dir, files);
    expect(publishGate(dir).some((line) => line.includes("0.0.0"))).toBe(true);
    writeFileSync(join(dir, "COMPILE.md"), "stale");
    expect(publishGate(dir).some((line) => line.includes("COMPILE.md"))).toBe(true);
    expect(publishGate(mkdtempSync(join(tmpdir(), "empty-"))).some((line) => line.includes("missing"))).toBe(true);
  });

  it("refuses Python package drift before a registry build", () => {
    const original = generateSurfaces(parseOpenApi("g", SPEC("1.0.0")), { sanitizeIds: true }).files;
    const cases: Array<{ name: string; change: (files: Record<string, string>) => void; detail: RegExp }> = [
      {
        name: "missing package copy",
        change: (files) => { delete files["sdk/__init__.py"]; },
        detail: /sdk\/__init__\.py is missing/,
      },
      {
        name: "missing typed marker",
        change: (files) => { delete files["sdk/py.typed"]; },
        detail: /sdk\/py\.typed is missing/,
      },
      {
        name: "client byte drift",
        change: (files) => { files["sdk/__init__.py"] = `${files["sdk/__init__.py"]}\n# stale\n`; },
        detail: /sdk\.py and sdk\/__init__\.py differ/,
      },
      {
        name: "flat module metadata",
        change: (files) => { files["pyproject.toml"] = (files["pyproject.toml"] ?? "").replace('packages = ["sdk"]', 'py-modules = ["sdk"]'); },
        detail: /does not package sdk\/__init__\.py and sdk\/py\.typed/,
      },
    ];
    for (const row of cases) {
      const files = { ...original };
      row.change(files);
      const dir = mkdtempSync(join(tmpdir(), "pub-python-"));
      writeGenerated(dir, files);
      expect(publishGate(dir), row.name).toEqual(expect.arrayContaining([expect.stringMatching(row.detail)]));
    }
  });
});
