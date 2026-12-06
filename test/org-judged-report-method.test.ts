import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHECKS } from "../src/org/judged/checks.js";
import { openLedger, OWN_CELL_RULE, SHOW_RULES } from "../src/org/judged/ledger.js";
import { PROBES } from "../src/org/judged/probes.js";
import { MIN_MEASURED_SHARE } from "../src/org/judged/score.js";
import { PROBE_NOT_RUN } from "../src/org/report/judged-wording.js";
import { buildMethod, loadCorrections } from "../src/org/report/method.js";
import { renderJudgedHtml } from "../src/org/report/page.js";
import { AGENT, buildHarbor } from "./fixtures/org-judged/report/harbor.js";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "fixtures/org-judged/report");
const EMPTY = { schema: "lockstep.precision/v1" as const, corpusHash: "", date: "", cells: [] };

describe("judged report method page", () => {
  const method = buildMethod(PROBES, new Map<string, string | true>([["sdk-sends-reference", true], ["live-deprecation", "no --probe and no sandbox URL"]]), openLedger(EMPTY));

  it("lists every probe with whether it was asked and why not", () => {
    expect(method.probes.map((row) => row.id)).toEqual(PROBES.map((probe) => probe.id));
    expect(method.probes.find((row) => row.id === "sdk-sends-reference")).toMatchObject({ ran: true });
    expect(method.probes.find((row) => row.id === "live-deprecation")).toMatchObject({ ran: false, why: "no --probe and no sandbox URL" });
    expect(method.probes.find((row) => row.id === "types-agree")).toMatchObject({ ran: false, why: PROBE_NOT_RUN });
  });

  it("states the show rule with the ledger's own numbers", () => {
    const rule = method.showRule.join("\n");
    expect(rule).toContain(`at least ${SHOW_RULES.high.minLabels} checked findings of the kind, at least ${Math.round(SHOW_RULES.high.minPoint! * 100)} percent real, and a lower bound of at least ${SHOW_RULES.high.minLower.toFixed(2)}`);
    expect(rule).toContain(`at least ${SHOW_RULES.medium.minLabels} checked findings and a lower bound of at least ${SHOW_RULES.medium.minLower.toFixed(2)}`);
    expect(rule).toContain(`${OWN_CELL_RULE.minLabels} or more checked findings of its own and fewer than ${Math.round(OWN_CELL_RULE.minShare * 100)} percent`);
    expect(rule).toContain("holds no measured cell yet");
  });

  it("states the score rule with the score's own bar and check count", () => {
    const rule = method.scoreRule.join("\n");
    expect(rule).toContain(`less than ${Math.round(MIN_MEASURED_SHARE * 100)} percent of the check weight`);
    const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen"];
    expect(rule).toContain(`share of ${words[CHECKS.length]} checks`);
    expect(rule).toContain("--show-score");
  });
});

describe("corrections log", () => {
  it("reads lockstep.corrections/v1 and prints each row on the page", () => {
    const rows = loadCorrections(join(HERE, "corrections.json"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ fingerprint: "lsf_0123456789abcdef", by: AGENT });
    expect(rows[1]!.fingerprint).toBeUndefined();
    const report = buildHarbor({ corrections: rows });
    expect(report.corrections.map((row) => row.date)).toEqual(["2026-11-20", "2026-11-28"]);
    const html = renderJudgedHtml(report);
    const block = html.split('<section id="corrections">')[1]!.split("</section>")[0]!;
    expect(block).toContain("lsf_0123456789abcdef");
    expect(block).toContain("Decision D2.");
    expect(loadCorrections(undefined)).toEqual([]);
    expect(renderJudgedHtml(buildHarbor())).toContain("No correction has been made");
  });

  it("refuses a malformed log with the reason", () => {
    expect(() => loadCorrections(join(HERE, "corrections-unknown-key.json"))).toThrow(/unknown key approvedBy/);
    expect(() => loadCorrections(join(HERE, "corrections-bad-fingerprint.json"))).toThrow(/fingerprint must be lsf_/);
    expect(() => loadCorrections(join(HERE, "absent.json"))).toThrow(/no such corrections file/);
    expect(() => loadCorrections(join(HERE, "harbor.ts"))).toThrow(/not JSON/);
  });
});
