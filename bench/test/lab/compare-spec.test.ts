import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMPARE_FAMILIES,
  COMPARE_INSTRUMENTS,
  COMPARE_OPPONENTS,
  compareSpecIssues,
  parseCompareInstruments,
  parseCompareSpec,
  publishedInstall,
} from "../../lab/compare-spec.js";

const SPEC = resolve("docs/compare-spec.md");

function stub(): string {
  const rows = COMPARE_OPPONENTS.map(
    (row) => `### CMP-${row.id}

**Family.** ${row.family}
**Artifact.** Published client or generated output for ${row.id}.
**Version.** 1.0.0
**Command.** \`npm install --ignore-scripts --prefix /tmp/lockstep-compare-${row.id} example@1.0.0\`
`,
  );
  return `# Compare specification\n\nInstruments wait for C2.\n\n${rows.join("\n")}`;
}

function instrumentBlock(
  losers: Record<string, string> = {
    A: "handwritten-mature",
    B: "handwritten-mature",
    C: "handwritten-mature",
    D: "none",
    E: "none",
    F: "none",
    G: "handwritten-mature",
    H: "handwritten-mature",
    I: "no-sdk",
    J: "commercial-generator",
    K: "free-generator",
    L: "handwritten-mature",
  },
): string {
  return COMPARE_INSTRUMENTS.map(
    (id) => `### INS-${id}

**Measures.** What instrument ${id} records for every frozen opponent family.
**Computed.** A mechanical rule of at least twenty characters for ${id}.
**Expect to lose.** ${losers[id]}
`,
  ).join("\n");
}

describe("compare opponent matrix", () => {
  it("freezes six families and eighteen opponents before any score", () => {
    expect([...COMPARE_FAMILIES]).toEqual([
      "free-generator",
      "commercial-generator",
      "handwritten-mature",
      "handwritten-small",
      "no-sdk",
      "lockstep",
    ]);
    expect(COMPARE_OPPONENTS.map((row) => row.id)).toEqual([
      "openapi-generator-ts",
      "openapi-generator-py",
      "polar",
      "openai",
      "cloudflare",
      "anthropic",
      "digitalocean",
      "stripe",
      "slack",
      "twilio",
      "octokit",
      "resend",
      "clerk",
      "plaid",
      "adyen",
      "raw-fetch",
      "raw-requests",
      "lockstep",
    ]);
  });

  it("loads every frozen opponent with artifact, version, and command", () => {
    const markdown = readFileSync(SPEC, "utf8");
    const rows = parseCompareSpec(markdown);
    expect(rows.map((row) => row.id)).toEqual(COMPARE_OPPONENTS.map((row) => row.id));
    for (const row of rows) {
      expect(row.artifact.length).toBeGreaterThan(12);
      expect(row.version.length).toBeGreaterThan(0);
      expect(row.command.length).toBeGreaterThan(20);
    }
    expect(compareSpecIssues(markdown)).toEqual([]);
    expect(markdown).toContain("openapi-generator-cli-7.19.0.jar");
    expect(markdown).not.toContain("docker run");
    expect(publishedInstall("npm install --ignore-scripts --prefix /tmp/lockstep-compare-stripe stripe@22.5.0")).toEqual({
      pkg: "stripe",
      version: "22.5.0",
    });
  });

  it("rejects a missing opponent and a latest pin", () => {
    const missing = stub().replace(/### CMP-octokit[\s\S]*?(?=### CMP-resend)/, "");
    expect(compareSpecIssues(missing)).toContain("missing opponent octokit");
    const floating = stub().replace("**Version.** 1.0.0", "**Version.** latest");
    expect(compareSpecIssues(floating).some((issue) => issue.includes("not pinned"))).toBe(true);
  });

  it("rejects an opponent that was not frozen in C1", () => {
    const extra = `${stub()}\n### CMP-square\n\n**Family.** handwritten-mature\n**Artifact.** Square Node SDK for the compare.\n**Version.** 45.1.0\n**Command.** \`npm install --ignore-scripts --prefix /tmp/lockstep-compare-square square@45.1.0\`\n`;
    expect(compareSpecIssues(extra)).toContain("undeclared opponent square");
  });
});

describe("compare instrument list", () => {
  it("loads twelve instruments with a measure, a computation, and expected losers", () => {
    const markdown = readFileSync(SPEC, "utf8");
    const rows = parseCompareInstruments(markdown);
    expect(rows.map((row) => row.id)).toEqual([...COMPARE_INSTRUMENTS]);
    for (const row of rows) {
      expect(row.measures.length).toBeGreaterThan(20);
      expect(row.computed.length).toBeGreaterThan(20);
      expect(row.expectToLose.length).toBeGreaterThan(0);
    }
    expect(rows.find((row) => row.id === "A")?.expectToLose).toContain("handwritten-mature");
    expect(compareSpecIssues(markdown)).toEqual([]);
  });

  it("rejects a missing instrument and a panel that does not expect to lose to handwritten-mature", () => {
    const missing = `${stub()}\n${instrumentBlock()}`.replace(/### INS-B[\s\S]*?(?=### INS-C)/, "");
    expect(compareSpecIssues(missing)).toContain("missing instrument B");
    const panel = `${stub()}\n${instrumentBlock({ ...Object.fromEntries(COMPARE_INSTRUMENTS.map((id) => [id, "none"])), A: "none", I: "no-sdk", H: "handwritten-mature", C: "handwritten-mature" })}`;
    expect(compareSpecIssues(panel)).toContain("A: must expect to lose to handwritten-mature");
  });

  it("rejects a list that expects to win every axis", () => {
    const allWin = `${stub()}\n${instrumentBlock(Object.fromEntries(COMPARE_INSTRUMENTS.map((id) => [id, "none"])))}`;
    expect(compareSpecIssues(allWin)).toContain("instrument list must expect to lose on at least three axes");
  });
});

