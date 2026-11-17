import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  firstResourceName,
  firstSharedResource,
  firstSharedResourceName,
  pickVendorFiles,
  resourceNameOverlap,
} from "../../lab/kit-panel.js";
import type { ApiIR } from "../../../src/ir.js";
import { formatRivalFinalDeclare, scoreRivalFinal, type RivalFinalSelection } from "../../lab/rival-panel.js";
import { pairWinsOurs, type K14PanelScore } from "../../lab/kit-panel.js";

function fakeIr(names: Array<{ name: string; singular: string }>): ApiIR {
  return {
    name: "demo",
    version: "1",
    baseUrl: "https://example.test",
    auth: "none",
    resources: names.map((row) => ({ name: row.name, singular: row.singular, operations: [] })),
    schemas: {},
    source: { openapi: "3.1.0", pathCount: names.length, operationCount: 0 },
  };
}

describe("R4 shared-resource picker", () => {
  it("picks the alphabetically first name that exists on both sides", () => {
    expect(resourceNameOverlap("account-links", "AccountLink")).toBe(true);
    expect(resourceNameOverlap("quotes", "Quote")).toBe(true);
    expect(resourceNameOverlap("quotes", "AccountLink")).toBe(false);
    expect(firstSharedResourceName(["quotes", "account-links", "customers"], ["AccountLink", "Customers"])).toBe(
      "account-links",
    );
    expect(firstSharedResourceName(["quotes", "customers"], ["AccountLink"])).toBeNull();
    expect(firstSharedResourceName(["keys"], ["AdminApiKeys"])).toBeNull();
  });

  it("does not change the old first-ours rule", () => {
    const ir = fakeIr([
      { name: "quotes", singular: "quote" },
      { name: "account-links", singular: "account-link" },
    ]);
    expect(firstResourceName(ir)).toBe("account-links");
    const mismatched = fakeIr([
      { name: "quotes", singular: "quote" },
      { name: "z-last", singular: "z-last" },
    ]);
    expect(firstResourceName(mismatched)).toBe("quotes");
  });

  it("finds a shared Stripe-like resource and marks an empty intersection NOT COMPARABLE", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-rival-"));
    mkdirSync(join(root, "resources"), { recursive: true });
    writeFileSync(join(root, "resources", "AccountLinks.ts"), "export class AccountLinks {}");
    writeFileSync(join(root, "resources", "Customers.ts"), "export class Customers {}");
    const ir = fakeIr([
      { name: "quotes", singular: "quote" },
      { name: "account-links", singular: "account-link" },
      { name: "customers", singular: "customer" },
    ]);
    expect(firstSharedResource(ir, root)).toEqual({ name: "account-links", singular: "account-link" });
    expect(firstSharedResource(fakeIr([{ name: "widgets", singular: "widget" }]), root)).toBeNull();
    mkdirSync(join(root, "api", "resources", "music", "client"), { recursive: true });
    writeFileSync(join(root, "api", "resources", "music", "client", "create.ts"), "export function create() {}");
    expect(firstSharedResource(fakeIr([{ name: "create", singular: "create" }]), root)).toBeNull();
    expect(firstSharedResource(fakeIr([{ name: "music", singular: "music" }]), root)).toEqual({
      name: "music",
      singular: "music",
    });
    writeFileSync(join(root, "resources", "Accounts.ts"), "export class Accounts {}");
    const stripeLike = pickVendorFiles(root, "account", "account");
    expect(stripeLike.resourceFile).toContain("Accounts.ts");
    expect(stripeLike.resourceFile).not.toContain("AccountLinks.ts");
    expect(stripeLike.resourceFallback).toBe(false);
    const rows: RivalFinalSelection[] = [
      {
        id: "stripe",
        comparable: true,
        oursFirst: false,
        mismatchedFirst: "quotes",
        shared: "account-links",
        note: "old ours-first quotes; shared account-links",
      },
      {
        id: "gap",
        comparable: false,
        oursFirst: true,
        mismatchedFirst: "widgets",
        shared: null,
        note: "NOT COMPARABLE: no resource name exists on both sides",
      },
    ];
    const page = formatRivalFinalDeclare(rows);
    expect(page).toContain("Declared before this run");
    expect(page).toContain("NOT COMPARABLE");
    expect(page).toContain("account-links");
    expect(page).not.toContain("—");
    const scored = scoreRivalFinal(rows, [{ id: "stripe", oursFirst: false, ours: "O", theirs: "T" }], [
      { reviewer: "opus", pair: "stripe", readabilityA: 8, readabilityB: 6, ergonomicsA: 8, ergonomicsB: 6, ship: "a", handwritten: "a", note: "vendor", handwrittenWhy: "" },
      { reviewer: "sol", pair: "stripe", readabilityA: 8, readabilityB: 6, ergonomicsA: 8, ergonomicsB: 6, ship: "a", handwritten: "a", note: "vendor", handwrittenWhy: "" },
      { reviewer: "grok", pair: "stripe", readabilityA: 7, readabilityB: 6, ergonomicsA: 7, ergonomicsB: 6, ship: "a", handwritten: "unsure", note: "vendor", handwrittenWhy: "" },
    ] satisfies K14PanelScore[]);
    expect(scored.skipped).toEqual(["gap"]);
    expect(scored.mb).toBe("0/1");
    expect(pairWinsOurs(scored.panel, "stripe", false)).toBe(false);
  });

  it("freezes the declared shared resources before scoring", () => {
    const page = readFileSync(resolve("experiments/rival/final-panel/DECLARE.md"), "utf8");
    expect(page).toContain("Declared before this run");
    expect(page).toContain("| stripe | 3 | B | accept | account | yes |");
    expect(page).toContain("| twilio | 3 | B | api20100401account | none | NOT COMPARABLE |");
    expect(page).toContain("| elevenlabs | 2 | A | access-all | audio-isolation | yes |");
    expect(page).not.toContain("—");
  });

  it("scores MBF 0/7 after the repaired picker and skips Twilio", () => {
    const results = JSON.parse(readFileSync(resolve("experiments/rival/final-panel/results.json"), "utf8")) as {
      mb: string;
      wins: string[];
      losses: string[];
      skipped: string[];
    };
    expect(results.mb).toBe("0/7");
    expect(results.wins).toEqual([]);
    expect(results.skipped).toEqual(["twilio"]);
    expect(results.losses).toEqual([
      "openai",
      "cloudflare",
      "anthropic",
      "polar",
      "vercel",
      "elevenlabs",
      "stripe",
    ]);
    const report = readFileSync(resolve("experiments/rival/final-panel/REPORT.md"), "utf8");
    expect(report).toContain("mismatched picker");
    expect(report).toContain("MBF is **0/7**");
    expect(report).toContain("This is the last panel of the project");
  });
});
