// lockstep explain <code>: every code of the table has a page; anything else exits 2.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { dispatch } from "../src/commands/registry.js";
import * as explain from "../src/commands/explain.js";
import { COMMANDS } from "../src/commands/index.js";
import { CODES } from "../src/judge/codes.js";
import { explainCode } from "../src/verdict/explain.js";
import { runCommand } from "./fixtures/selftest/command.js";

const here = process.cwd();
const cache = mkdtempSync(join(tmpdir(), "explain-"));
afterAll(() => rmSync(cache, { recursive: true, force: true }));
const run = (argv: string[]) => runCommand("explain", explain, argv, here, cache);

describe("lockstep explain", () => {
  it("is a command of the table", () => {
    expect(COMMANDS.find((row) => row.name === "explain")?.flags).toEqual([]);
  });

  it("knows every code of the code table, and prints the table's own text", async () => {
    const codes = Object.keys(CODES);
    expect(codes.length).toBeGreaterThanOrEqual(50);
    for (const code of codes) {
      const got = await run([code]);
      expect(got.code, code).toBe(0);
      expect(got.stdout).toBe(explainCode(code));
      expect(got.stdout).toContain(code);
      expect(got.stdout).toMatch(/Confirm by hand/);
      expect(got.stdout).toMatch(/\nFix\. /);
      expect(got.stderr).toBe("");
    }
  });

  it("reads a code in lower case, and several codes in one call", async () => {
    const got = await run(["ls-req-route", "LS-DEC-FORWARD-COMPAT"]);
    expect(got.code).toBe(0);
    expect(got.stdout).toBe(`${explainCode("LS-REQ-ROUTE")}\n${explainCode("LS-DEC-FORWARD-COMPAT")}`);
  });

  it.each([["LS-NOT-A-CODE"], ["constructor"], ["__proto__"]])("an unknown code %s exits 2 and prints nothing on stdout", async (code) => {
    const got = await run([code]);
    expect(got.code).toBe(2);
    expect(got.stdout).toBe("");
    expect(got.stderr).toContain(`unknown code ${code}`);
  });

  it("one unknown code among known ones exits 2 and explains none", async () => {
    const got = await run(["LS-REQ-ROUTE", "LS-NOPE"]);
    expect(got.code).toBe(2);
    expect(got.stdout).toBe("");
  });

  it("no code exits 2 and lists every code", async () => {
    const got = await run([]);
    expect(got.code).toBe(2);
    expect(got.stdout).toBe("");
    for (const code of Object.keys(CODES)) expect(got.stderr).toContain(code);
  });

  it("is reached through the command table: lockstep explain <code> prints the page and exits 0", async () => {
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (out.push(String(chunk)), true));
    try {
      expect(await dispatch(["explain", "LS-ATT-UNSAFE-REPEATED"])).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(out.join("")).toBe(explainCode("LS-ATT-UNSAFE-REPEATED"));
  });
});
