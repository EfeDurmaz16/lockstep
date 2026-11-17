import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { k14OursFirst, pairWinsOurs, writeK14Prompt, type K14PanelScore } from "../../lab/kit-panel.js";
import { PARITY_VENDORS } from "../../lab/parity-diff.js";
import {
  PARITY_FAMILY2,
  PARITY_FAMILY3,
  PARITY_MB2_BASELINE,
  formatParityReport,
  handwrittenShare,
  loadFamily2Pairs,
  mergeFamily2P5Replies,
  mergeFamily2Replies,
  mergeFamily3Replies,
  parityOursFirst,
  scoreParityPanel,
} from "../../lab/parity-panel.js";

const hasPrivateBenchmarkSpecs = existsSync(resolve("experiments/benchmark/specs/stripe.spec"));

describe("P4 family-2 panel freeze", () => {
  it("uses the P1 vendor list, not DigitalOcean", () => {
    expect(PARITY_FAMILY2).toEqual(["openai", "cloudflare", "anthropic", "polar", "vercel"]);
    expect(PARITY_FAMILY2).toEqual(PARITY_VENDORS.map((row) => row.id));
    expect(PARITY_FAMILY2).not.toContain("digitalocean");
    expect(PARITY_FAMILY3).toEqual(["stripe", "twilio"]);
    expect(PARITY_MB2_BASELINE).toEqual({
      wins: 0,
      pairs: 5,
      source: "C6 S7 slice (openai, anthropic, cloudflare, polar, digitalocean)",
    });
  });

  it("keeps the S7 A/B assignment and prompt, including the handwritten question", () => {
    for (const id of PARITY_FAMILY2) {
      expect(parityOursFirst(id)).toBe(k14OursFirst(id));
    }
    const prompt = writeK14Prompt([
      { id: "openai", oursFirst: parityOursFirst("openai"), ours: "export class Client {}", theirs: "export class Keys {}" },
    ]);
    expect(prompt).toMatch(/hand written|handwritten/i);
    expect(prompt).not.toMatch(/Lockstep|Stainless|Speakeasy|DigitalOcean/i);
    expect(prompt).toContain("## Pair 1");
    expect(prompt).toContain('"ship":"a|b|both|neither"');
  });

  it("loads the committed P3 excerpts and does not retarget Polar or Anthropic", () => {
    const pairs = loadFamily2Pairs();
    expect(pairs.map((row) => row.id)).toEqual(PARITY_FAMILY2);
    expect(pairs.find((row) => row.id === "polar")?.theirs).toMatch(/export (type|interface|class|declare)/);
    expect(readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8")).toMatch(/ackBetaTrue/);
    expect(pairs.find((row) => row.id === "openai")?.ours).toContain("AdminApiKeysListParams");
  });

  it("counts a win only on majority ship-ours and reports both MB2 numbers", () => {
    const pairs = [
      { id: "openai", oursFirst: false, ours: "O", theirs: "T" },
      { id: "polar", oursFirst: false, ours: "O", theirs: "T" },
    ];
    const panel: K14PanelScore[] = [
      { reviewer: "opus", pair: "openai", readabilityA: 8, readabilityB: 6, ergonomicsA: 8, ergonomicsB: 6, ship: "a", handwritten: "a", note: "named params", handwrittenWhy: "" },
      { reviewer: "sol", pair: "openai", readabilityA: 8, readabilityB: 6, ergonomicsA: 8, ergonomicsB: 6, ship: "a", handwritten: "unsure", note: "named params", handwrittenWhy: "" },
      { reviewer: "grok", pair: "openai", readabilityA: 7, readabilityB: 6, ergonomicsA: 7, ergonomicsB: 6, ship: "b", handwritten: "b", note: "still thin", handwrittenWhy: "" },
      { reviewer: "opus", pair: "polar", readabilityA: 8, readabilityB: 4, ergonomicsA: 8, ergonomicsB: 4, ship: "a", handwritten: "a", note: "vendor types", handwrittenWhy: "" },
      { reviewer: "sol", pair: "polar", readabilityA: 8, readabilityB: 4, ergonomicsA: 8, ergonomicsB: 4, ship: "a", handwritten: "a", note: "vendor types", handwrittenWhy: "" },
      { reviewer: "grok", pair: "polar", readabilityA: 8, readabilityB: 5, ergonomicsA: 8, ergonomicsB: 5, ship: "a", handwritten: "unsure", note: "vendor types", handwrittenWhy: "" },
    ];
    expect(pairWinsOurs(panel, "openai", false)).toBe(false);
    expect(pairWinsOurs(panel, "polar", false)).toBe(false);
    const scored = scoreParityPanel(2, pairs, panel);
    expect(scored.mb).toBe("0/2");
    expect(scored.wins).toEqual([]);
    expect(handwrittenShare(panel, pairs)).toEqual({ ours: 1, theirs: 3, unsure: 2, decided: 4 });
    const page = formatParityReport(scored);
    expect(page).toContain("MB2 is **0/2**");
    expect(page).toContain("Baseline was **0/5**");
    expect(page).toContain("Vercel stands in for DigitalOcean");
  });

  it("still has the committed P1 excerpts on disk", () => {
    const openai = readFileSync(resolve("experiments/parity/excerpts/openai-ours.ts"), "utf8");
    const anthropic = readFileSync(resolve("experiments/parity/excerpts/anthropic-ours.ts"), "utf8");
    expect(openai).not.toMatch(/^\s+\* operationId:/m);
    expect(openai).toContain("AdminApiKeysListParams");
    expect(anthropic).toMatch(/\back:\s*\(/);
    expect(anthropic).not.toContain("ackBetaTrue");
  });

  it("writes a five-pair prompt with no product names in the instructions", () => {
    const prompt = readFileSync(resolve("experiments/parity/p4/PANEL.md"), "utf8");
    expect(prompt.match(/## Pair \d/g)).toEqual(["## Pair 1", "## Pair 2", "## Pair 3", "## Pair 4", "## Pair 5"]);
    expect(prompt.slice(0, 500)).toMatch(/hand written|handwritten/i);
    expect(prompt.slice(0, 500)).not.toMatch(/Lockstep|Stainless|Speakeasy/i);
  });

  it("writes a P5 panel that drops the leftover method name and does not clobber P4", () => {
    const p5 = readFileSync(resolve("experiments/parity/p5/PANEL.md"), "utf8");
    const p4Anthropic = readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8");
    const p5Anthropic = readFileSync(resolve("experiments/parity/p5/excerpts/anthropic-a.ts"), "utf8");
    expect(p5.match(/## Pair \d/g)).toEqual(["## Pair 1", "## Pair 2", "## Pair 3", "## Pair 4", "## Pair 5"]);
    expect(p5.slice(0, 500)).toMatch(/hand written|handwritten/i);
    expect(p4Anthropic).toContain("ackBetaTrue");
    expect(p5Anthropic).toMatch(/\back:\s*\(/);
    expect(p5Anthropic).not.toContain("ackBetaTrue");
  });

  it("scores the three P4 replies as 1/5 with Polar the only majority", () => {
    const before = readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8");
    const report = mergeFamily2Replies();
    expect(report.panel).toHaveLength(15);
    expect(report.mb).toBe("1/5");
    expect(report.wins).toEqual(["polar"]);
    expect(report.losses).toEqual(["openai", "cloudflare", "anthropic", "vercel"]);
    expect(report.handwritten.ours).toBe(1);
    expect(report.handwritten.decided).toBe(8);
    expect(readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8")).toBe(before);
    expect(before).toContain("ackBetaTrue");
  });

  it("writes a two-pair family-3 prompt with no product names", () => {
    const prompt = readFileSync(resolve("experiments/parity/p6/PANEL.md"), "utf8");
    expect(prompt.match(/## Pair \d/g)).toEqual(["## Pair 1", "## Pair 2"]);
    expect(prompt.slice(0, 500)).toMatch(/hand written|handwritten/i);
    expect(prompt.slice(0, 500)).not.toMatch(/Lockstep|Stainless|Speakeasy|Stripe|Twilio/i);
    expect(parityOursFirst("stripe")).toBe(false);
    expect(parityOursFirst("twilio")).toBe(false);
  });

  it("scores the three P5 replies as 0/5 after the leftover name is gone", () => {
    const p4 = readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8");
    const report = mergeFamily2P5Replies();
    expect(report.panel).toHaveLength(15);
    expect(report.mb).toBe("0/5");
    expect(report.wins).toEqual([]);
    expect(report.losses).toEqual(["openai", "cloudflare", "anthropic", "polar", "vercel"]);
    expect(report.handwritten.ours).toBe(0);
    expect(report.handwritten.theirs).toBe(3);
    expect(report.handwritten.decided).toBe(3);
    expect(readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8")).toBe(p4);
    expect(readFileSync(resolve("experiments/parity/p5/excerpts/anthropic-a.ts"), "utf8")).not.toContain("ackBetaTrue");
  });

  it.skipIf(!hasPrivateBenchmarkSpecs)("scores the three P6 replies as 0/2 and does not clobber family 2", () => {
    const p4 = readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8");
    const p5 = readFileSync(resolve("experiments/parity/p5/REPORT.md"), "utf8");
    const report = mergeFamily3Replies();
    expect(report.mb).toBe("0/2");
    expect(report.wins).toEqual([]);
    expect(report.losses).toEqual(["stripe", "twilio"]);
    expect(report.handwritten).toEqual({ ours: 0, theirs: 6, unsure: 0, decided: 6 });
    expect(readFileSync(resolve("experiments/parity/p4/excerpts/anthropic-a.ts"), "utf8")).toBe(p4);
    expect(readFileSync(resolve("experiments/parity/p5/REPORT.md"), "utf8")).toBe(p5);
  });
});
