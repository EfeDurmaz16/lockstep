import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces, kitVersion } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { publishGate } from "../src/publish.js";

const SPEC = (version: string) =>
  JSON.stringify({
    openapi: "3.0.3", info: { title: "P", version }, servers: [{ url: "https://p.example" }],
    paths: { "/x": { get: { operationId: "getX", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } } },
  });

describe("the published version comes from the spec, never a placeholder", () => {
  it("uses a cross-ecosystem version, falls back from vendor labels, and validates overrides", () => {
    expect(kitVersion(parseOpenApi("a", SPEC("1.2.3")))).toBe("1.2.3");
    expect(kitVersion(parseOpenApi("b", SPEC("2026-07-29.dahlia")))).toBe("0.1.0");
    expect(kitVersion(parseOpenApi("pre", SPEC("1.2.3-pre.4")))).toBe("1.2.3-pre.4");
    expect(kitVersion(parseOpenApi("vendor", SPEC("1.2.3-SNAPSHOT")))).toBe("0.1.0");
    expect(kitVersion(parseOpenApi("vendor", SPEC("1.2.3-oas3")))).toBe("0.1.0");
    expect(kitVersion(parseOpenApi("leading-zero", SPEC("01.2.3")))).toBe("0.1.0");
    expect(kitVersion(parseOpenApi("prerelease-leading-zero", SPEC("1.2.3-rc.01")))).toBe("0.1.0");
    expect(kitVersion(parseOpenApi("c", SPEC("1.2.3")), "9.9.9")).toBe("9.9.9");
    expect(() => kitVersion(parseOpenApi("bad", SPEC("1.2.3")), "9.9.9-SNAPSHOT")).toThrow(/not portable/);
    expect(() => kitVersion(parseOpenApi("bad", SPEC("1.2.3")), "01.2.3")).toThrow(/not portable/);
    expect(() => kitVersion(parseOpenApi("bad", SPEC("1.2.3")), "1.2.3-rc.01")).toThrow(/not portable/);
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
    expect(files["pyproject.toml"]).toContain('license = "MIT"');
  });
});

describe("publish fails closed", () => {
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
});
