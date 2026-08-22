import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  C6_FAMILY1_OPPONENT,
  C6_FAMILY1_SPEC,
  C6_PANEL_FAMILIES,
  c6FamilyOf,
  c6S7PairsByFamily,
  firstOpponentInFamily,
} from "../src/compare-c6.js";
import { COMPARE_OPPONENTS } from "../src/compare-spec.js";
import { firstResourceName, k14OursFirst, pairWinsOurs, writeK14Prompt, type K14PanelScore } from "../src/kit-panel.js";
import { parseOpenApi } from "../src/parse.js";

const harbor = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));

describe("C6 family panel freeze", () => {
  it("maps the S7 pairs by C1 family and does not invent new vendors", () => {
    const byFamily = c6S7PairsByFamily();
    expect(C6_PANEL_FAMILIES).toEqual([
      "free-generator",
      "commercial-generator",
      "handwritten-mature",
      "handwritten-small",
    ]);
    expect(byFamily["free-generator"]).toEqual([]);
    expect(byFamily["commercial-generator"]).toEqual([
      "openai",
      "anthropic",
      "cloudflare",
      "polar",
      "digitalocean",
    ]);
    expect(byFamily["handwritten-mature"]).toEqual(["stripe", "twilio"]);
    expect(byFamily["handwritten-small"]).toEqual(["plaid", "adyen", "resend", "clerk"]);
    expect(byFamily["not-c1"]).toEqual(["square", "zendesk"]);
    expect(byFamily.dropped).toEqual(["shopify", "linear"]);
    expect(c6FamilyOf("openapi-generator-ts")).toBe("free-generator");
    expect(c6FamilyOf("slack")).toBe("handwritten-mature");
  });

  it("uses the first C1 free-generator opponent and Harbor as the family-1 spec", () => {
    expect(firstOpponentInFamily("free-generator")).toBe("openapi-generator-ts");
    expect(C6_FAMILY1_OPPONENT).toBe("openapi-generator-ts");
    expect(C6_FAMILY1_SPEC).toBe("harbor");
    expect(firstResourceName(harbor)).toBe("customers");
    expect(COMPARE_OPPONENTS.find((row) => row.id === C6_FAMILY1_OPPONENT)?.family).toBe("free-generator");
  });

  it("keeps the S7 excerpt rule and prompt, including the handwritten question", () => {
    const oursFirst = k14OursFirst(C6_FAMILY1_OPPONENT);
    expect(oursFirst).toBe(k14OursFirst(C6_FAMILY1_OPPONENT));
    const prompt = writeK14Prompt([
      { id: C6_FAMILY1_OPPONENT, oursFirst, ours: "export class ApiError {}", theirs: "export class RuntimeError {}" },
    ]);
    expect(prompt).toMatch(/hand written|handwritten/i);
    expect(prompt).not.toMatch(/generated|Lockstep|openapi-generator/i);
    expect(prompt).toContain("## Pair 1");
    expect(prompt).toContain("Sample A");
    expect(prompt).toContain("Sample B");
    expect(prompt).toContain('"ship":"a|b|both|neither"');
  });

  it("slices S7 by C1 family and does not re-score those pairs", () => {
    const s7 = JSON.parse(readFileSync(resolve("experiments/benchmark/s7/results.json"), "utf8")) as {
      pairs: Array<{ id: string; kept: boolean; oursFirst: boolean }>;
      panel: Array<{ pair: string; ship: "a" | "b" | "both" | "neither" }>;
    };
    const byFamily = c6S7PairsByFamily();
    const wins = (family: keyof typeof byFamily) =>
      byFamily[family].filter((id) => {
        const pair = s7.pairs.find((row) => row.id === id);
        return pair?.kept && pairWinsOurs(s7.panel as K14PanelScore[], id, pair.oursFirst);
      });
    expect(wins("commercial-generator")).toEqual([]);
    expect(wins("handwritten-mature")).toEqual([]);
    expect(wins("handwritten-small")).toEqual(["adyen", "resend"]);
    expect(wins("not-c1")).toEqual([]);
    expect(byFamily["free-generator"]).toEqual([]);
  });
});
