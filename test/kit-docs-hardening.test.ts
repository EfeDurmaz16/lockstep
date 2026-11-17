import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";

const fixture = (name: string) => readFileSync(resolve("test/fixtures/docs-review", name), "utf8");

function typecheck(files: Record<string, string>, names: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-docs-hardening-"));
  try {
    writeGenerated(dir, files);
    const errors = strictTypeErrors(dir, names);
    if (!errors) throw new Error("node ambient types did not resolve");
    return errors.map((row) => `${row.file}:${row.line} ${row.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("doc comments carry spec values as text, never as code", () => {
  it("keeps a spec value containing the comment terminator inside the @example", () => {
    const text = fixture("comment-close.yaml");
    const files = generateSurfaces(parseOpenApi("comment-close", text), { sanitizeIds: true, specText: text }).files;
    expect(typecheck(files, ["sdk.ts", "cli.ts", "mcp.ts"])).toEqual([]);
    // The documented call still shows the value a reader sends, escaped for the comment only.
    expect(files["sdk.ts"]).toContain('client.widgets.list({ filter: "*\\/ ;(globalThis as any).pwned2 = 1; /*" })');
  }, 60_000);
});

describe("install lines name a registry only when the project owns the name", () => {
  const harborText = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
  const harbor = parseOpenApi("harbor", harborText);

  it("installs from the folder when lockstep.yaml declares no publish target", () => {
    // `harbor` is derived from the spec title and already belongs to someone else on npm and PyPI.
    const files = generateSurfaces(harbor).files;
    for (const path of ["README.md", "llms.txt", "llms-full.txt", "AGENTS.md"]) {
      expect(files[path], path).not.toMatch(/(npm|pip) install harbor\b/);
    }
    expect(files["README.md"]).toContain("npm install /path/to/harbor-kit");
    expect(files["README.md"]).toContain("pip install /path/to/harbor-kit");
    expect(files["README.md"]).toContain("This package is not published to npm or PyPI yet.");
    expect(files["llms.txt"]).toContain("`npm install /path/to/harbor-kit`");
  });

  it("installs from the registry by the declared name", () => {
    const files = generateSurfaces(harbor, { publish: { npm: { name: "@acme/harbor" }, pypi: { distribution: "acme-harbor" } } }).files;
    expect(files["README.md"]).toContain("npm install @acme/harbor");
    expect(files["README.md"]).toContain("pip install acme-harbor");
    expect(files["README.md"]).not.toContain("not published");
    expect(files["llms.txt"]).toContain("`npm install @acme/harbor` or `pip install acme-harbor`.");
  });

  it("names only the registry that is declared", () => {
    const files = generateSurfaces(harbor, { publish: { npm: { name: "@acme/harbor" } } }).files;
    expect(files["README.md"]).toContain("npm install @acme/harbor");
    expect(files["README.md"]).toContain("pip install /path/to/harbor-kit");
    expect(files["README.md"]).toContain("This package is not published to PyPI yet.");
  });
});
