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
