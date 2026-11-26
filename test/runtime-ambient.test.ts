// The ambient-authority lint over src: green on the tree with its allowlist, red when a new site
// appears outside the list, and red when a site goes away and its row is not lowered.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AMBIENT_ALLOWLIST_PATH, ambientCounts, ambientLint, readAmbientAllowlist } from "../src/runtime/ambient.js";

const REPO = resolve(".");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-ambient-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A copy of src, so a test can change a file without touching the tree. */
function copyOfSrc(name: string): string {
  const root = join(scratch, name);
  cpSync(join(REPO, "src"), join(root, "src"), { recursive: true });
  return root;
}

describe("ambient-authority lint", () => {
  it("is green on the tree: every legacy site is listed, no row is stale", () => {
    const result = ambientLint(REPO);
    expect(result.problems.map((problem) => problem.message)).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("every row names an owner PR and a reason, and no row is for src/runtime", () => {
    const rows = readAmbientAllowlist(REPO);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.ownerPr, row.file).toBeGreaterThanOrEqual(1);
      expect(row.ownerPr, row.file).toBeLessThanOrEqual(10);
      expect(row.why.length, row.file).toBeGreaterThan(10);
      expect(row.file.startsWith("src/runtime/"), row.file).toBe(false);
    }
  });

  it("is red when a file outside the list gains process.env", () => {
    const root = copyOfSrc("new-site");
    const file = join(root, "src", "ir.ts");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nexport const leaked = process.env.LOCKSTEP_AMBIENT_CANARY;\n`);
    const result = ambientLint(root);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([expect.objectContaining({ file: "src/ir.ts", kind: "process.env", count: 1, allowed: 0 })]);
  });

  it("is red when a listed file goes over its count", () => {
    const root = copyOfSrc("over");
    const file = join(root, "src", "packages.ts");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nexport const second = () => fetch("https://example.test");\n`);
    const result = ambientLint(root);
    expect(result.problems).toEqual([expect.objectContaining({ file: "src/packages.ts", kind: "fetch", count: 3, allowed: 2 })]);
  });

  it("is red when a count drops and the row is not lowered, and green again once it is", () => {
    const root = copyOfSrc("shrunk");
    const file = join(root, "src", "python-floor.ts");
    const text = readFileSync(file, "utf8");
    const before = ambientCounts("src/python-floor.ts", text)["process.env"]!;
    expect(before).toBeGreaterThan(1);
    // Drop one process.env read: the file now reads a constant there.
    const index = text.lastIndexOf("process.env.PATHEXT");
    expect(index).toBeGreaterThan(0);
    writeFileSync(file, `${text.slice(0, index)}undefined${text.slice(index + "process.env.PATHEXT".length)}`);
    const stale = ambientLint(root);
    expect(stale.ok).toBe(false);
    expect(stale.problems).toEqual([]);
    expect(stale.stale).toEqual([expect.objectContaining({ file: "src/python-floor.ts", kind: "process.env", max: before })]);
    const listPath = join(root, AMBIENT_ALLOWLIST_PATH);
    const list = JSON.parse(readFileSync(listPath, "utf8")) as { rows: Array<{ file: string; kind: string; max: number }> };
    for (const row of list.rows) if (row.file === "src/python-floor.ts" && row.kind === "process.env") row.max = before - 1;
    writeFileSync(listPath, JSON.stringify(list));
    expect(ambientLint(root).ok).toBe(true);
  });

  it("counts code, not text: a template string, a comment and a property named fetch are not sites", () => {
    const counts = ambientCounts(
      "x.ts",
      [
        "// process.env.X and fetch(url) in a comment",
        "const kit = String.raw`process.env.TOKEN; await fetch(url); import 'node:child_process';`;",
        "const client = { fetch: (u: string) => u };",
        "client.fetch('x');",
        "import type { IncomingMessage } from 'node:http';",
        "export { kit };",
      ].join("\n"),
    );
    expect(counts).toEqual({});
    const real = ambientCounts(
      "y.ts",
      [
        "import { spawn } from 'node:child_process';",
        "import { createServer } from 'node:http';",
        "const token = process.env.LOCKSTEP_TOKEN;",
        "const f = fetch as unknown as (u: string) => Promise<unknown>;",
        "await fetch('https://example.test');",
        "await globalThis.fetch('https://example.test');",
        "const cp = await import('node:child_process');",
        "export { spawn, createServer, token, f, cp };",
      ].join("\n"),
    );
    expect(real).toEqual({ child_process: 2, http: 1, "process.env": 1, fetch: 3 });
  });
});
