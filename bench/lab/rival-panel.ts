import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateSurfaces } from "../../src/generate.js";
import {
  decodeK14Handwritten,
  decodeK14Ship,
  firstResourceName,
  firstSharedResource,
  k14OursFirst,
  pairWinsOurs,
  parseK14Reply,
  prepareK14Excerpt,
  sliceNamedResource,
  vendorRoot,
  writeK14Prompt,
  type K14PanelScore,
} from "./kit-panel.js";
import { parseOpenApi } from "../../src/parse.js";
import { handwrittenShare, PARITY_FAMILY3_VENDORS, PARITY_REVIEWERS, type ParityPanelPair } from "./parity-panel.js";
import { ensureVercelSdk, vercelVendorRoot } from "./parity-diff.js";
import { packageRoot } from "../../src/project.js";
import { RIVAL_FAMILY2 } from "./rival-roster.js";

export const RIVAL_FINAL_DIR = "experiments/rival/final-panel";

export const RIVAL_FAMILY3 = PARITY_FAMILY3_VENDORS.map((row) => ({
  id: row.id,
  npm: row.npm,
  spec: row.spec,
  installPrefix: "",
}));

export const RIVAL_FINAL_PAIRS = [
  ...RIVAL_FAMILY2.map((row) => ({
    id: row.id,
    npm: row.npm,
    spec: row.spec,
    installPrefix: row.installPrefix,
  })),
  ...RIVAL_FAMILY3,
] as const;

export interface RivalFinalSelection {
  id: string;
  comparable: boolean;
  oursFirst: boolean;
  mismatchedFirst: string;
  shared: string | null;
  note: string;
}

export function rivalVendorRoot(repo: string, vendor: { npm: string; installPrefix: string }): string {
  if (vendor.npm === "@vercel/sdk") return vercelVendorRoot();
  if (vendor.installPrefix) {
    const fromPrefix = join(vendor.installPrefix, "node_modules", ...vendor.npm.split("/"));
    if (existsSync(fromPrefix)) return fromPrefix;
  }
  return vendorRoot(repo, vendor.npm);
}

export function selectSharedPair(
  repo: string,
  vendor: { id: string; npm: string; spec: string; installPrefix: string },
): { selection: RivalFinalSelection; pair?: ParityPanelPair } {
  const ir = parseOpenApi(vendor.id, readFileSync(join(repo, vendor.spec), "utf8"));
  const mismatched = firstResourceName(ir);
  const vendorDir = rivalVendorRoot(repo, vendor);
  const shared = existsSync(vendorDir) ? firstSharedResource(ir, vendorDir) : null;
  if (!shared) {
    return {
      selection: {
        id: vendor.id,
        comparable: false,
        oursFirst: k14OursFirst(vendor.id),
        mismatchedFirst: mismatched,
        shared: null,
        note: "NOT COMPARABLE: no resource name exists on both sides",
      },
    };
  }
  const sliced = sliceNamedResource(ir, shared.name);
  const files = generateSurfaces(sliced, { sanitizeIds: true }).files;
  const prepared = prepareK14Excerpt({
    id: vendor.id,
    sdk: files["sdk.ts"] ?? "",
    vendorRoot: vendorDir,
    resource: shared.name,
    singular: shared.singular,
  });
  return {
    selection: {
      id: vendor.id,
      comparable: true,
      oursFirst: k14OursFirst(vendor.id),
      mismatchedFirst: mismatched,
      shared: shared.name,
      note:
        shared.name === mismatched
          ? "shared resource equals the old first-ours name"
          : `old ours-first ${mismatched}; shared ${shared.name}`,
    },
    pair: { id: vendor.id, oursFirst: k14OursFirst(vendor.id), ours: prepared.ours, theirs: prepared.theirs },
  };
}

export function formatRivalFinalDeclare(rows: RivalFinalSelection[]): string {
  const lines = [
    "# Final panel picker (R4, declared)",
    "",
    "Date 2026-08-22.",
    "",
    "Declared before this run. The picker is repaired once.",
    "Take the alphabetically first resource that exists on both sides.",
    "If the intersection is empty, the pair is NOT COMPARABLE.",
    "Prompt, A/B rule, line caps, and reviewers stay frozen.",
    "Previous MB numbers used a mismatched picker.",
    "",
    "| Pair | Family | Ours is | Old first-ours | Shared resource | Comparable |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const family = RIVAL_FAMILY3.some((item) => item.id === row.id) ? "3" : "2";
    lines.push(
      `| ${row.id} | ${family} | ${row.oursFirst ? "A" : "B"} | ${row.mismatchedFirst} | ${row.shared ?? "none"} | ${row.comparable ? "yes" : "NOT COMPARABLE"} |`,
    );
  }
  lines.push("", "Reviewers: opus, sol, grok. One cell per comparable pair. This is the last panel of the project.", "");
  return `${lines.join("\n")}\n`;
}

export function writeRivalFinalPacks(repo = packageRoot()): {
  selections: RivalFinalSelection[];
  pairs: ParityPanelPair[];
} {
  ensureVercelSdk();
  const dest = join(repo, RIVAL_FINAL_DIR);
  mkdirSync(join(dest, "excerpts"), { recursive: true });
  mkdirSync(join(dest, "replies"), { recursive: true });
  for (const name of readdirSync(join(dest, "excerpts"))) {
    rmSync(join(dest, "excerpts", name));
  }
  const selections: RivalFinalSelection[] = [];
  const pairs: ParityPanelPair[] = [];
  for (const vendor of RIVAL_FINAL_PAIRS) {
    const ready = selectSharedPair(repo, vendor);
    selections.push(ready.selection);
    if (ready.pair) pairs.push(ready.pair);
  }
  writeFileSync(join(dest, "DECLARE.md"), formatRivalFinalDeclare(selections));
  writeFileSync(join(dest, "PANEL.md"), `${writeK14Prompt(pairs)}\n`);
  for (const pair of pairs) {
    const a = pair.oursFirst ? pair.ours : pair.theirs;
    const b = pair.oursFirst ? pair.theirs : pair.ours;
    writeFileSync(join(dest, "excerpts", `${pair.id}-a.ts`), `${a}\n`);
    writeFileSync(join(dest, "excerpts", `${pair.id}-b.ts`), `${b}\n`);
  }
  writeFileSync(
    join(dest, "selection.json"),
    `${JSON.stringify(
      {
        rule: "first shared resource, localeCompare en; empty intersection is NOT COMPARABLE",
        selections,
      },
      null,
      2,
    )}\n`,
  );
  return { selections, pairs };
}

export interface RivalFinalReport {
  selections: RivalFinalSelection[];
  pairs: ParityPanelPair[];
  panel: K14PanelScore[];
  wins: string[];
  losses: string[];
  skipped: string[];
  mb: string;
  handwritten: ReturnType<typeof handwrittenShare>;
}

export function scoreRivalFinal(
  selections: RivalFinalSelection[],
  pairs: ParityPanelPair[],
  panel: K14PanelScore[],
): RivalFinalReport {
  const skipped = selections.filter((row) => !row.comparable).map((row) => row.id);
  const wins = pairs.filter((pair) => pairWinsOurs(panel, pair.id, pair.oursFirst)).map((pair) => pair.id);
  const losses = pairs.filter((pair) => !wins.includes(pair.id)).map((pair) => pair.id);
  return {
    selections,
    pairs,
    panel,
    wins,
    losses,
    skipped,
    mb: `${wins.length}/${pairs.length}`,
    handwritten: handwrittenShare(panel, pairs),
  };
}

export function formatRivalFinalReport(input: RivalFinalReport): string {
  const hw = input.handwritten;
  const lines = [
    "# Final blind panel (R4 / MBF)",
    "",
    "Date 2026-08-22.",
    "",
    "The picker changed once. Earlier MB numbers compared different resources when the two sides did not share a first name.",
    "This run takes the alphabetically first resource that exists on both sides. Empty intersection is NOT COMPARABLE.",
    "Prompt, A/B rule, line caps, and reviewers are the frozen K14 text. This is the last panel of the project.",
    "",
    "Previous numbers measured with a mismatched picker: K14 3/13, K15 2/13, S7 2/13, P4 MB2 1/5, P5 MB2 0/5, P6 MB3 0/2.",
    "",
    "## Selection",
    "",
    "| Pair | Family | Ours is | Old first-ours | Shared resource | Comparable |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of input.selections) {
    const family = RIVAL_FAMILY3.some((item) => item.id === row.id) ? "3" : "2";
    lines.push(
      `| ${row.id} | ${family} | ${row.oursFirst ? "A" : "B"} | ${row.mismatchedFirst} | ${row.shared ?? "none"} | ${row.comparable ? "yes" : "NOT COMPARABLE"} |`,
    );
  }
  lines.push(
    "",
    "## Per-reviewer scores",
    "",
    "| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship | Handwritten |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | --- |",
  );
  if (!input.panel.length) lines.push("| (pending) | | | | | | | |");
  for (const row of input.panel) {
    lines.push(
      `| ${row.reviewer} | ${row.pair} | ${row.readabilityA} | ${row.readabilityB} | ${row.ergonomicsA} | ${row.ergonomicsB} | ${row.ship} | ${row.handwritten} |`,
    );
  }
  lines.push(
    "",
    "## Spread and decoded ship",
    "",
    "| Pair | Ours is | Ship | Handwritten | Readability spread | Ergonomics spread |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const pair of input.pairs) {
    const rows = input.panel.filter((item) => item.pair === pair.id);
    const reads = rows.flatMap((row) => [row.readabilityA, row.readabilityB]);
    const ergs = rows.flatMap((row) => [row.ergonomicsA, row.ergonomicsB]);
    const ship = rows.map((row) => `${row.reviewer}:${decodeK14Ship(row.ship, pair.oursFirst)}`).join(" ");
    const hand = rows.map((row) => `${row.reviewer}:${decodeK14Handwritten(row.handwritten, pair.oursFirst)}`).join(" ");
    const readSpread = reads.length ? `${Math.min(...reads)}-${Math.max(...reads)}` : "pending";
    const ergSpread = ergs.length ? `${Math.min(...ergs)}-${Math.max(...ergs)}` : "pending";
    lines.push(`| ${pair.id} | ${pair.oursFirst ? "A" : "B"} | ${ship || "pending"} | ${hand || "pending"} | ${readSpread} | ${ergSpread} |`);
  }
  if (input.skipped.length) {
    lines.push("", "NOT COMPARABLE: " + input.skipped.join(", ") + ".", "");
  }
  lines.push(
    "",
    "## MBF",
    "",
    `MBF is **${input.mb}** comparable pairs. A pair counts only when a majority of reviewers ship ours.`,
    `Skipped: ${input.skipped.length ? input.skipped.join(", ") : "none"}.`,
    `Wins: ${input.wins.length ? input.wins.join(", ") : "none"}. Losses: ${input.losses.length ? input.losses.join(", ") : "none"}.`,
    `MBHW this run: **${hw.ours}/${hw.decided || 0}** decided votes named ours (${hw.ours} ours / ${hw.theirs} vendor / ${hw.unsure} unsure).`,
    "",
    "Earlier MB numbers stay in the record and are mismatched-picker measurements. Do not retune this panel.",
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
        .map((item) => `${item.reviewer}: ${item.note}`.trim());
      lines.push(`- ${pair.id}: ${notes.join(" / ") || "no note"}`);
    }
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function writeRivalFinalReport(repo: string, report: RivalFinalReport): void {
  const dest = join(repo, RIVAL_FINAL_DIR);
  writeFileSync(join(dest, "REPORT.md"), formatRivalFinalReport(report));
  writeFileSync(
    join(dest, "results.json"),
    `${JSON.stringify(
      {
        mb: report.mb,
        wins: report.wins,
        losses: report.losses,
        skipped: report.skipped,
        handwritten: report.handwritten,
        selections: report.selections,
        panel: report.panel,
      },
      null,
      2,
    )}\n`,
  );
}

export function mergeRivalFinalReplies(
  repo = packageRoot(),
  replies: { reviewer: string; raw: string }[],
): RivalFinalReport {
  const dest = join(repo, RIVAL_FINAL_DIR);
  const selections = JSON.parse(readFileSync(join(dest, "selection.json"), "utf8")).selections as RivalFinalSelection[];
  const pairs: ParityPanelPair[] = selections
    .filter((row) => row.comparable)
    .map((row) => ({
      id: row.id,
      oursFirst: row.oursFirst,
      ours: readFileSync(join(dest, "excerpts", `${row.id}-${row.oursFirst ? "a" : "b"}.ts`), "utf8").trim(),
      theirs: readFileSync(join(dest, "excerpts", `${row.id}-${row.oursFirst ? "b" : "a"}.ts`), "utf8").trim(),
    }));
  const panel = replies.flatMap((reply) => parseK14Reply(reply.raw, pairs.map((pair) => pair.id), reply.reviewer));
  const report = scoreRivalFinal(selections, pairs, panel);
  writeRivalFinalReport(repo, report);
  for (const reply of replies) {
    const start = reply.raw.indexOf("{");
    const end = reply.raw.lastIndexOf("}");
    const body = start >= 0 && end >= 0 ? JSON.stringify(JSON.parse(reply.raw.slice(start, end + 1)), null, 2) : reply.raw;
    writeFileSync(join(dest, "replies", `${reply.reviewer}.json`), `${body}\n`);
  }
  return report;
}

export { PARITY_REVIEWERS, parseK14Reply, pairWinsOurs };
