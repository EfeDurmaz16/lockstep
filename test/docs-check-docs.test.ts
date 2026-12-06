// docs/docs-check.md and the help text name only flags the command accepts (ci-github/CG-08 checks workflow
// snippets under docs/; this covers every example line of the page and every flag of the help).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocsCheckArgs } from "../src/commands/docs-check.js";
import { DOCS_CHECK_HELP } from "../src/docs/help-text.js";

const page = readFileSync(join(import.meta.dirname, "..", "docs", "docs-check.md"), "utf8");

/** Words after `lockstep docs-check` on each line of a fenced block, quotes not needed in this page. */
function commandLines(text: string): string[][] {
  const out: string[][] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) continue;
    const at = line.indexOf("lockstep docs-check ");
    if (at !== -1) out.push(line.slice(at + "lockstep docs-check ".length).trim().split(/\s+/));
  }
  return out;
}

describe("docs/docs-check.md", () => {
  it("every docs-check line in a code block parses", () => {
    const lines = commandLines(page);
    expect(lines.length).toBeGreaterThanOrEqual(7);
    for (const words of lines) expect(() => parseDocsCheckArgs(words), words.join(" ")).not.toThrow();
  });

  it("every flag in the flag table and in the help text is accepted", () => {
    // The flag table's rows start with the flag; the help names every flag.
    const table = page.split("\n").filter((line) => line.startsWith("| `--")).join("\n");
    const flags = new Set([...table.matchAll(/`(--[a-z-]+)/g), ...DOCS_CHECK_HELP.matchAll(/(--[a-z-]+)/g)].map((match) => match[1]!));
    const value = new Set(["--spec", "--sdk", "--cli", "--cli-source", "--host", "--base-url", "--set", "--format", "--out", "--baseline", "--max-pages", "--delay-ms", "--site-out", "--patch", "--config"]);
    expect(flags.size).toBeGreaterThan(15);
    for (const flag of flags) {
      const argv = value.has(flag) ? ["docs", flag, flag === "--set" ? "a=b" : flag === "--base-url" ? "https://api.example.com" : flag === "--format" ? "json" : flag.endsWith("pages") || flag.endsWith("-ms") ? "5" : "x"] : ["docs", flag];
      let refused = "";
      try {
        parseDocsCheckArgs(argv);
      } catch (error) {
        refused = String(error);
      }
      // A flag alone may need a partner (--cli-source needs --cli); it is never unknown.
      expect([flag, refused]).not.toEqual([flag, expect.stringContaining("unknown flag")]);
    }
  });

  it("holds no em dash", () => {
    expect(page).not.toContain(String.fromCharCode(0x2014));
    expect(DOCS_CHECK_HELP).not.toContain(String.fromCharCode(0x2014));
  });
});
