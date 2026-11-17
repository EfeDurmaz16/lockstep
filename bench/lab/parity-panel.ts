import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateSurfaces } from "../../src/generate.js";
import {
  decodeK14Handwritten,
  decodeK14Ship,
  firstResourceName,
  k14OursFirst,
  pairWinsOurs,
  parseK14Reply,
  prepareK14Excerpt,
  sliceFirstResource,
  writeK14Prompt,
  type K14PanelScore,
} from "./kit-panel.js";
import { parseOpenApi } from "../../src/parse.js";
import { PARITY_EXCERPT_DIR, PARITY_VENDORS, vendorRootFor, type ParityVendorId } from "./parity-diff.js";
import { packageRoot } from "../../src/project.js";

export const PARITY_FAMILY2 = PARITY_VENDORS.map((row) => row.id);
export const PARITY_FAMILY3 = ["stripe", "twilio"] as const;
export const PARITY_FAMILY3_VENDORS = [
  { id: "stripe", npm: "stripe", spec: "experiments/benchmark/specs/stripe.spec" },
  { id: "twilio", npm: "twilio", spec: "experiments/corpus/snapshots/twilio.json" },
] as const;
export const PARITY_REVIEWERS = ["opus", "sol", "grok"] as const;
export const PARITY_P4_DIR = "experiments/parity/p4";
export const PARITY_P5_DIR = "experiments/parity/p5";
export const PARITY_P6_DIR = "experiments/parity/p6";
export const PARITY_MB2_BASELINE = { wins: 0, pairs: 5, source: "C6 S7 slice (openai, anthropic, cloudflare, polar, digitalocean)" };
export const PARITY_MB3_BASELINE = { wins: 0, pairs: 2, source: "C6 S7 slice (stripe, twilio)" };
export const PARITY_MBHW_BASELINE = { ours: 1, decided: 31, source: "S7 13-pair decided handwritten votes" };

export type ParityFamilyId = 2 | 3;

export interface ParityPanelPair {
  id: string;
  oursFirst: boolean;
  ours: string;
  theirs: string;
}

export interface ParityHandwrittenShare {
  ours: number;
  theirs: number;
  unsure: number;
  decided: number;
}

export interface ParityPanelReport {
  family: ParityFamilyId;
  pairs: ParityPanelPair[];
  panel: K14PanelScore[];
  wins: string[];
  losses: string[];
  mb: string;
  handwritten: ParityHandwrittenShare;
}

export function parityOursFirst(id: string): boolean {
  return k14OursFirst(id);
}

export function excerptPair(
  repo: string,
  vendor: { id: string; npm: string; spec: string },
): ParityPanelPair {
  const ir = parseOpenApi(vendor.id, readFileSync(join(repo, vendor.spec), "utf8"));
  const first = firstResourceName(ir);
  const resource = ir.resources.find((row) => row.name === first);
  const sliced = sliceFirstResource(ir);
  const files = generateSurfaces(sliced, { sanitizeIds: true }).files;
  const prepared = prepareK14Excerpt({
    id: vendor.id,
    sdk: files["sdk.ts"] ?? "",
    vendorRoot: vendorRootFor(repo, vendor.npm),
    resource: first,
    singular: resource?.singular ?? first,
  });
  return { id: vendor.id, oursFirst: parityOursFirst(vendor.id), ours: prepared.ours, theirs: prepared.theirs };
}

export function loadFamily3Pairs(repo = packageRoot()): ParityPanelPair[] {
  return PARITY_FAMILY3_VENDORS.map((vendor) => excerptPair(repo, vendor));
}

export function loadFamily2Pairs(repo = packageRoot()): ParityPanelPair[] {
  return PARITY_FAMILY2.map((id) => {
    const ours = readFileSync(join(repo, PARITY_EXCERPT_DIR, `${id}-ours.ts`), "utf8").trim();
    const theirs = readFileSync(join(repo, PARITY_EXCERPT_DIR, `${id}-theirs.ts`), "utf8").trim();
    return { id, oursFirst: parityOursFirst(id), ours, theirs };
  });
}

export function handwrittenShare(panel: K14PanelScore[], pairs: { id: string; oursFirst: boolean }[]): ParityHandwrittenShare {
  let ours = 0;
  let theirs = 0;
  let unsure = 0;
  for (const pair of pairs) {
    for (const row of panel.filter((item) => item.pair === pair.id)) {
      const mark = decodeK14Handwritten(row.handwritten, pair.oursFirst);
      if (mark === "ours") ours += 1;
      else if (mark === "theirs") theirs += 1;
      else unsure += 1;
    }
  }
  return { ours, theirs, unsure, decided: ours + theirs };
}

export function scoreParityPanel(family: ParityFamilyId, pairs: ParityPanelPair[], panel: K14PanelScore[]): ParityPanelReport {
  const wins = pairs.filter((pair) => pairWinsOurs(panel, pair.id, pair.oursFirst)).map((pair) => pair.id);
  const losses = pairs.filter((pair) => !wins.includes(pair.id)).map((pair) => pair.id);
  return {
    family,
    pairs,
    panel,
    wins,
    losses,
    mb: `${wins.length}/${pairs.length}`,
    handwritten: handwrittenShare(panel, pairs),
  };
}

export function formatParityReport(input: ParityPanelReport, cycle?: "p4" | "p5" | "p6"): string {
  const baseline = input.family === 2 ? PARITY_MB2_BASELINE : PARITY_MB3_BASELINE;
  const label = input.family === 2 ? "MB2" : "MB3";
  const heading =
    cycle === "p5"
      ? "# Family 2 blind panel (P5)"
      : cycle === "p6" || input.family === 3
        ? "# Family 3 blind panel (P6)"
        : "# Family 2 blind panel (P4)";
  const lines = [
    heading,
    "",
    "Same frozen excerpt rule as K14/S7/C6: up to 30 resource lines and 30 error lines, no category backfill, anonymized.",
    "A/B assignment is sha1(id)[0] % 2. Reviewers were not told which sample is generated. The prompt text was not changed.",
    input.family === 2
      ? `Family 2 here is the parity list: ${PARITY_FAMILY2.join(", ")}. Vercel stands in for DigitalOcean. That substitution was frozen at P1. The C6 baseline 0/5 used DigitalOcean, not Vercel. The frozen picker still matches Polar to a model type and Anthropic to a reexport.`
      : `Family 3 is the S7 handwritten-mature slice: ${PARITY_FAMILY3.join(", ")}. Slack and Octokit were not in S7.`,
    "",
    "A pair counts only when a majority of reviewers ship ours.",
    "",
    "## Selection",
    "",
    "| Pair | Ours is |",
    "| --- | --- |",
  ];
  for (const pair of input.pairs) {
    lines.push(`| ${pair.id} | ${pair.oursFirst ? "A" : "B"} |`);
  }
  lines.push("", "## Per-reviewer scores", "", "| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship | Handwritten |", "| --- | --- | ---: | ---: | ---: | ---: | --- | --- |");
  if (!input.panel.length) lines.push("| (pending) | | | | | | | |");
  for (const row of input.panel) {
    lines.push(
      `| ${row.reviewer} | ${row.pair} | ${row.readabilityA} | ${row.readabilityB} | ${row.ergonomicsA} | ${row.ergonomicsB} | ${row.ship} | ${row.handwritten} |`,
    );
  }
  lines.push("", "## Spread and decoded ship", "", "| Pair | Ours is | Ship | Handwritten | Readability spread | Ergonomics spread |", "| --- | --- | --- | --- | --- | --- |");
  for (const pair of input.pairs) {
    const rows = input.panel.filter((item) => item.pair === pair.id);
    const reads = rows.flatMap((row) => [row.readabilityA, row.readabilityB]);
    const ergs = rows.flatMap((row) => [row.ergonomicsA, row.ergonomicsB]);
    const ship = rows.map((row) => `${row.reviewer}:${decodeK14Ship(row.ship, pair.oursFirst)}`).join(" ");
    const hand = rows.map((row) => `${row.reviewer}:${decodeK14Handwritten(row.handwritten, pair.oursFirst)}`).join(" ");
    lines.push(
      `| ${pair.id} | ${pair.oursFirst ? "A" : "B"} | ${ship || "pending"} | ${hand || "pending"} | ${spread(reads)} | ${spread(ergs)} |`,
    );
  }
  const hw = input.handwritten;
  lines.push(
    "",
    `## ${label}`,
    "",
    `${label} is **${input.mb}**. Baseline was **${baseline.wins}/${baseline.pairs}** (${baseline.source}).`,
    `MBHW this run: **${hw.ours}/${hw.decided || 0}** decided votes named ours (${hw.ours} ours / ${hw.theirs} vendor / ${hw.unsure} unsure). S7 baseline was ${PARITY_MBHW_BASELINE.ours}/${PARITY_MBHW_BASELINE.decided}.`,
    "",
    "## why they preferred a side",
    "",
  );
  if (!input.panel.length) {
    lines.push("Pending reviewer replies.");
  } else {
    for (const pair of input.pairs) {
      const notes = input.panel
        .filter((item) => item.pair === pair.id)
        .map((item) => `${item.reviewer}: ${item.note}`.trim())
        .filter((note) => note.length > `${note.split(":")[0]}:`.length);
      lines.push(`- ${pair.id}: ${notes.join(" / ") || "no note"}`);
    }
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function formatParityTaxonomy(input: ParityPanelReport, cycle?: "p4" | "p5" | "p6"): string {
  const heading = cycle === "p5" ? "# P5 taxonomy" : cycle === "p6" || input.family === 3 ? "# P6 taxonomy" : "# P4 taxonomy";
  const lines = [
    heading,
    "",
    "Reviewer words only. No conclusions that a cell does not support.",
    "",
  ];
  for (const pair of input.pairs) {
    const win = input.wins.includes(pair.id);
    lines.push(`## ${pair.id} (${win ? "win" : "loss"})`, "");
    for (const row of input.panel.filter((item) => item.pair === pair.id)) {
      const ship = decodeK14Ship(row.ship, pair.oursFirst);
      const hand = decodeK14Handwritten(row.handwritten, pair.oursFirst);
      lines.push(`- ${row.reviewer} ship=${ship} handwritten=${hand}: ${row.note}`);
      if (row.handwrittenWhy) lines.push(`  handwritten why: ${row.handwrittenWhy}`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function writeParityPanelFiles(
  repo: string,
  dir: string,
  report: ParityPanelReport,
  opts?: { rewritePrompt?: boolean },
): { panelPath: string; reportPath: string; resultsPath: string } {
  const dest = join(repo, dir);
  mkdirSync(dest, { recursive: true });
  mkdirSync(join(dest, "excerpts"), { recursive: true });
  mkdirSync(join(dest, "replies"), { recursive: true });
  const panelPath = join(dest, "PANEL.md");
  if (opts?.rewritePrompt !== false) {
    writeFileSync(panelPath, `${writeK14Prompt(report.pairs)}\n`);
    for (const pair of report.pairs) {
      const a = pair.oursFirst ? pair.ours : pair.theirs;
      const b = pair.oursFirst ? pair.theirs : pair.ours;
      writeFileSync(join(dest, "excerpts", `${pair.id}-a.ts`), `${a}\n`);
      writeFileSync(join(dest, "excerpts", `${pair.id}-b.ts`), `${b}\n`);
    }
  }
  const reportPath = join(dest, "REPORT.md");
  const resultsPath = join(dest, "results.json");
  const cycle = dir.endsWith("/p5") || dir.endsWith("p5") ? "p5" : dir.endsWith("/p6") || dir.endsWith("p6") ? "p6" : "p4";
  writeFileSync(reportPath, formatParityReport(report, cycle));
  writeFileSync(join(dest, "TAXONOMY.md"), formatParityTaxonomy(report, cycle));
  writeFileSync(
    resultsPath,
    `${JSON.stringify(
      {
        family: report.family,
        ids: report.pairs.map((pair) => pair.id),
        oursFirst: Object.fromEntries(report.pairs.map((pair) => [pair.id, pair.oursFirst])),
        mb: report.mb,
        wins: report.wins,
        losses: report.losses,
        handwritten: report.handwritten,
        panel: report.panel,
      },
      null,
      2,
    )}\n`,
  );
  return { panelPath, reportPath, resultsPath };
}

export function prepareFamily2Panel(repo = packageRoot(), dir = PARITY_P4_DIR): { panelPath: string; pairs: ParityPanelPair[] } {
  const pairs = loadFamily2Pairs(repo);
  const written = writeParityPanelFiles(repo, dir, scoreParityPanel(2, pairs, []));
  return { panelPath: written.panelPath, pairs };
}

export function prepareFamily2P5Panel(repo = packageRoot()): { panelPath: string; pairs: ParityPanelPair[] } {
  return prepareFamily2Panel(repo, PARITY_P5_DIR);
}

export function prepareFamily3Panel(repo = packageRoot()): { panelPath: string; pairs: ParityPanelPair[] } {
  const pairs = loadFamily3Pairs(repo);
  const written = writeParityPanelFiles(repo, PARITY_P6_DIR, scoreParityPanel(3, pairs, []));
  return { panelPath: written.panelPath, pairs };
}

export function mergeFamily2Replies(repo = packageRoot(), dir = PARITY_P4_DIR): ParityPanelReport {
  const pairs = loadFamily2Pairs(repo);
  const replies = PARITY_REVIEWERS.map((reviewer) => ({
    reviewer,
    raw: loadReplyFile(join(repo, dir, "replies", `${reviewer}.json`)),
  }));
  return mergeParityReplies(repo, dir, 2, pairs, replies);
}

export function mergeFamily2P5Replies(repo = packageRoot()): ParityPanelReport {
  return mergeFamily2Replies(repo, PARITY_P5_DIR);
}

export function mergeFamily3Replies(repo = packageRoot()): ParityPanelReport {
  const pairs = loadFamily3Pairs(repo);
  const replies = PARITY_REVIEWERS.map((reviewer) => ({
    reviewer,
    raw: loadReplyFile(join(repo, PARITY_P6_DIR, "replies", `${reviewer}.json`)),
  }));
  return mergeParityReplies(repo, PARITY_P6_DIR, 3, pairs, replies);
}

export function mergeParityReplies(
  repo: string,
  dir: string,
  family: ParityFamilyId,
  pairs: ParityPanelPair[],
  replies: { reviewer: string; raw: string }[],
): ParityPanelReport {
  const panel = replies.flatMap((reply) => parseK14Reply(reply.raw, pairs.map((pair) => pair.id), reply.reviewer));
  const report = scoreParityPanel(family, pairs, panel);
  writeParityPanelFiles(repo, dir, report, { rewritePrompt: false });
  for (const reply of replies) {
    writeFileSync(join(repo, dir, "replies", `${reply.reviewer}.json`), `${extractJson(reply.raw)}\n`);
  }
  return report;
}

function extractJson(raw: string): string {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < 0) return raw;
  return JSON.stringify(JSON.parse(raw.slice(start, end + 1)), null, 2);
}

function spread(values: number[]): string {
  if (!values.length) return "pending";
  return `${Math.min(...values)}-${Math.max(...values)}`;
}

export function loadReplyFile(path: string): string {
  if (!existsSync(path)) throw new Error(`missing reply ${path}`);
  return readFileSync(path, "utf8");
}

export type { K14PanelScore, ParityVendorId };
