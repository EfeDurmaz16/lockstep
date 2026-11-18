#!/usr/bin/env node
// One-shot extraction of the 15 rubric row files (bench/data/rubrics/<area>.json) from the research notes.
//
//   node bench/scripts/extract-rubrics.mjs <research-dir> <design-pr1.md> [--write]
//
// <research-dir> is experiments/research/2026-11-17 of the main checkout (internal/rubric-*.md live there).
// The six surface rubrics are read from their criteria tables (or, for TypeScript, from the bold row
// paragraphs). The nine system rubrics are read from design-pr1.md section 6.4. Owners, tags, requiredBy
// and judged rows follow design-pr1.md section 6.3. Without --write it prints the counts only.
// The output is the stick: after PR 1 merges a row is never edited by this script again (the guard
// rejects a changed rule, buyerFirst or owner).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const [researchDir, designPath, ...flags] = process.argv.slice(2);
if (!researchDir || !designPath) {
  process.stderr.write("usage: extract-rubrics.mjs <research-dir> <design-pr1.md> [--write]\n");
  process.exit(2);
}
const write = flags.includes("--write");
const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "../data/rubrics");

const BUYER_FIRST = {
  "ts-sdk": ["N1", "N5", "E1", "R3", "P1", "S1", "A1", "T1", "D1", "D2"],
  "py-sdk": ["D1", "A1", "T1", "N3", "E1", "P1", "T2", "N2", "C6", "R2"],
  "go-sdk": ["N1", "T1", "C1", "T2", "E1", "P1", "R1", "D1", "D2", "TS1"],
  cli: ["HLP-4", "HLP-2", "NAM-5", "AUT-1", "OUT-2", "NAM-3", "INP-4", "ERR-2", "OUT-3", "PAG-1"],
  mcp: ["S1", "A1", "A5", "S3", "D1", "E2", "P2", "A4", "T2", "V3"],
  docs: ["DOC1", "N1", "T1", "E1", "P1", "R1", "L1", "DOC4", "AG4", "V2"],
};

const SURFACES = [
  { area: "ts-sdk", file: "rubric-ts-sdk.md", from: /^## The rubric/, style: "bold" },
  { area: "py-sdk", file: "rubric-py-sdk.md", from: /^## The rubric/, style: "table" },
  { area: "go-sdk", file: "rubric-go-sdk.md", from: /^## 4\. Criteria by area/, style: "table" },
  { area: "cli", file: "rubric-cli.md", from: /^## 3\. The rubric/, style: "table" },
  { area: "mcp", file: "rubric-mcp.md", from: /^## 4\. The rubric/, style: "table" },
  { area: "docs", file: "rubric-docs.md", from: /^## 3\. Criteria/, style: "table" },
];

// Rows whose own test cannot be run by code (taste, "reads hand-made", a human or a panel decides).
// Read from each row's test column by hand; every other row is machine.
const JUDGED = {
  "ts-sdk": [],
  "py-sdk": [],
  "go-sdk": [],
  cli: [],
  mcp: ["Q4"], // "lockstep eval with a model key ... blind scoring": a model run, never a machine verdict
  docs: [],
};

const clean = (text) => text.replace(/\s+/g, " ").trim();
const firstSentence = (text) => {
  const plain = clean(text.replace(/`/g, ""));
  const end = plain.search(/[.!?](\s|$)/);
  const sentence = end > 0 ? plain.slice(0, end) : plain;
  return sentence.length > 90 ? `${sentence.slice(0, 87).trimEnd()}...` : sentence;
};
const sectionName = (heading) => clean(heading.replace(/^#+\s*/, "").replace(/^[\d.]+\s*/, "").replace(/\s*\([A-Z]+\)\s*$/, ""));

function ownerFor(area, section, id) {
  const s = section.toLowerCase();
  if (area === "docs") {
    if (["N1", "T1", "E1", "P1", "R1", "L1"].includes(id)) return 6;
    if (s === "cli" || id === "AG4") return 7;
    if (/version/.test(s)) return 8;
    return 9;
  }
  if (/^docs$|readme|reference/.test(s)) return 9;
  if (/version|change/.test(s)) return 8;
  if (/agent/.test(s) && area.endsWith("-sdk")) return 7;
  return area.endsWith("-sdk") ? 6 : 7;
}
function tagsFor(section) {
  const s = section.toLowerCase();
  const tags = [];
  if (/retr|idempot|timeout|paginat/.test(s)) tags.push("wire");
  if (/auth|safety|credential/.test(s)) tags.push("security");
  return tags;
}

function surfaceRows({ area, file, from, style }) {
  const path = join(researchDir, "internal", file);
  const lines = readFileSync(path, "utf8").split("\n");
  const rows = [];
  let inside = false;
  let section = "";
  let inTable = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (from.test(line)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    if (/^## /.test(line)) break;
    if (/^### /.test(line)) {
      section = sectionName(line);
      inTable = false;
      continue;
    }
    if (style === "bold") {
      const match = /^\*\*([A-Z][A-Za-z]*\d+)\s*(★)?\s+(.+?)\.?\*\*\s*$/.exec(line);
      if (!match) continue;
      let rule = "";
      for (let next = index + 1; next < lines.length && !/^\*\*/.test(lines[next]) && !/^#/.test(lines[next]); next += 1) {
        const ruleLine = /^- Rule:\s*(.+)$/.exec(lines[next]);
        if (ruleLine) {
          rule = clean(ruleLine[1]);
          break;
        }
      }
      rows.push({ id: match[1], star: Boolean(match[2]), title: clean(match[3]), rule, section, line: index + 1 });
      continue;
    }
    if (/^\| ID \|/.test(line)) {
      inTable = true;
      continue;
    }
    if (!line.startsWith("|")) {
      inTable = false;
      continue;
    }
    if (!inTable || /^\| -/.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    const idCell = cells[0] ?? "";
    const idMatch = /^([A-Z][A-Za-z]*-?\d+[a-z]?)\b\s*(.*)$/.exec(idCell);
    if (!idMatch) continue;
    const marker = idMatch[2];
    const rule = clean(cells[1] ?? "");
    rows.push({ id: idMatch[1], star: /★|\*|top 10/i.test(marker), title: firstSentence(rule), rule, section, line: index + 1 });
  }
  return rows.map((row) => {
    const buyerFirst = BUYER_FIRST[area].includes(row.id);
    const tags = tagsFor(row.section);
    return {
      id: `${area}/${row.id}`,
      title: row.title,
      rule: row.rule,
      section: row.section,
      buyerFirst,
      owner: ownerFor(area, row.section, row.id),
      mode: JUDGED[area].includes(row.id) ? "judged" : "machine",
      tags,
      requiredBy: buyerFirst || tags.length > 0 ? 1 : "owner",
      source: `internal/${file}:${row.line}`,
      _star: row.star,
    };
  });
}

const SYSTEM_AREAS = ["check-engine", "change-impact", "published-audit", "fleet-report", "drift-matrix", "ci-github", "cold-start", "security", "architecture"];

function systemRows() {
  const lines = readFileSync(designPath, "utf8").split("\n");
  const out = new Map(SYSTEM_AREAS.map((area) => [area, []]));
  let area;
  let inside = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^### 6\.4 /.test(line)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    if (/^### /.test(line) || /^## /.test(line)) break;
    const heading = /^#### ([a-z-]+)/.exec(line);
    if (heading) {
      area = heading[1];
      if (!out.has(area)) throw new Error(`unknown system area ${area} at design line ${index + 1}`);
      continue;
    }
    if (!area || !line.startsWith("| ")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (!/^[A-Z]+-\d+$/.test(cells[0] ?? "")) continue;
    const [id, bf, own, ruleText] = cells;
    const judged = /^judged:/i.test(ruleText);
    const rule = clean(ruleText.replace(/^judged:\s*/i, ""));
    out.get(area).push({
      id: `${area}/${id}`,
      title: firstSentence(rule),
      rule,
      section: area,
      buyerFirst: bf === "yes",
      owner: Number(own),
      mode: judged ? "judged" : "machine",
      tags: area === "security" ? ["security"] : [],
      requiredBy: 1,
      source: `design-pr1.md:${index + 1}`,
    });
  }
  return out;
}

const report = [];
const files = new Map();
for (const surface of SURFACES) {
  const rows = surfaceRows(surface);
  const ids = rows.map((row) => row.id);
  const twice = ids.filter((id, index) => ids.indexOf(id) !== index);
  const starNotBf = rows.filter((row) => row._star && !row.buyerFirst).map((row) => row.id);
  const bfNotStar = rows.filter((row) => !row._star && row.buyerFirst).map((row) => row.id);
  const missingBf = BUYER_FIRST[surface.area].filter((id) => !ids.includes(`${surface.area}/${id}`));
  report.push({ area: surface.area, rows: rows.length, buyerFirst: rows.filter((row) => row.buyerFirst).length, twice, starNotBf, bfNotStar, missingBf, judged: JUDGED[surface.area] });
  files.set(surface.area, rows.map(({ _star, ...row }) => row));
}
for (const [area, rows] of systemRows()) {
  report.push({ area, rows: rows.length, buyerFirst: rows.filter((row) => row.buyerFirst).length, judged: rows.filter((row) => row.mode === "judged").map((row) => row.id) });
  files.set(area, rows);
}
// Rows the research rubrics do not carry, added by the F1 instrument review (campaign2 review of PR 1,
// blocker 2): no SDK row checked that a call sends the request the spec describes. Appended last so
// every extracted row keeps its place; a rerun of this script reproduces them.
const WIRE_RULE =
  "Every call sends the request the spec describes: the spec's method and path, every query parameter the caller gives (0 and false included) with its value, and a body that is the caller's JSON with a content type the spec declares; and the call returns the scripted 2xx response as a value.";
for (const area of ["ts-sdk", "py-sdk", "go-sdk"]) {
  files.get(area).push({
    id: `${area}/W1`,
    title: "Calls send the request the spec describes",
    rule: WIRE_RULE,
    section: "Wire correctness",
    buyerFirst: false,
    owner: 6,
    mode: "machine",
    tags: ["wire"],
    requiredBy: 1,
    source: "campaign2/review-f1: instrument review blocker 2 (no SDK row compared the recorded request with the spec)",
  });
}
process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
if (write) {
  mkdirSync(outDir, { recursive: true });
  for (const [area, rows] of files) {
    writeFileSync(join(outDir, `${area}.json`), `${JSON.stringify({ schema: "bench.rubric/v1", area, rows }, null, 2)}\n`);
  }
  process.stdout.write(`wrote ${files.size} rubric files to ${outDir}\n`);
}
