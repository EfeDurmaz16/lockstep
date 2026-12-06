#!/usr/bin/env node
// One-time import of the fleet hand checks in the corpus reports (campaign2/corpus-*.md) that are
// tables of finding id and verdict, matched to the corpus agents' recorded fleet.json runs. Run
// from the repo root after fleet.mjs (it appends orgs to wire/fleet/findings.json):
//   node bench/truth/import/corpus-fleet.mjs <research-dir> <corpus-scratch-dir>
// A block (one org run) is taken only when at least 80% of its finding ids exist in the chosen run
// and share a route segment or two words with the hand-check text; the rest are reported, not guessed.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fromFleetJson } from "../../../dist/bench/truth/tools/fleet-json.js";
import { fleetUnitOf } from "../../../dist/bench/truth/tools/fleet.js";

const [research, corpus] = process.argv.slice(2);
if (!research || !corpus) throw new Error("usage: corpus-fleet.mjs <research-dir> <corpus-scratch-dir>");
const OUT = join(process.cwd(), "bench", "data", "labels", "wire", "fleet");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const CLASS = { T: "defect", "T-weak": "true-not-defect", Partial: "false", F: "false" };
const lock = readJson(join(process.cwd(), "bench", "data", "corpus", "fleets.lock.json"));
const ALIAS = { stytch: "stytchauth", together: "togethercomputer", sendgrid: "sendgrid", easypost: "easypost", docusign: "docusign" };

function fleetRuns(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "clones" || name === "src" || name === "node_modules") continue;
    if (statSync(path).isDirectory()) fleetRuns(path, out);
    else if (name === "fleet.json") out.push(path);
  }
  return out;
}
/** "F01 to F04, F06, F09 to F16" to [F01, F02, ...]. */
function ids(text) {
  const out = [];
  for (const part of text.replace(/\*\*/g, "").split(/,|\band\b/)) {
    const range = /F(\d+)\s+to\s+F(\d+)/.exec(part);
    if (range) for (let at = Number(range[1]); at <= Number(range[2]); at += 1) out.push(`F${String(at).padStart(2, "0")}`);
    else for (const match of part.matchAll(/F(\d+)\b/g)) out.push(`F${String(Number(match[1])).padStart(2, "0")}`);
  }
  return [...new Set(out)];
}
function verdicts(text) {
  return [...text.replace(/\*\*/g, "").matchAll(/\b(T-weak|Partial|T|F)\b/g)].map((match) => match[1]);
}
const tokens = (text) => new Set(String(text).toLowerCase().split(/[^a-z0-9_]+/).filter((word) => word.length >= 4));
function overlaps(handText, finding) {
  const mine = tokens(handText);
  const theirs = tokens(`${finding.title ?? ""} ${(finding.operations ?? []).join(" ")}`);
  let shared = 0;
  for (const word of mine) if (theirs.has(word)) shared += 1;
  return shared >= 2 || (shared >= 1 && /\//.test(handText));
}

const GROUPS = ["ai", "content-commerce", "identity", "messaging", "payments", "forms-finance", "infra", "observability", "saas"];
const blocks = [];
for (const group of GROUPS) {
  const lines = readFileSync(join(research, "campaign2", `corpus-${group}.md`), "utf8").split("\n");
  const start = lines.findIndex((line) => /^## .*(hand[- ]check|fleet verdicts)/i.test(line));
  if (start < 0) continue;
  let heading = "";
  let header = [];
  for (let index = start + 1; index < lines.length && !/^## /.test(lines[index]); index += 1) {
    const line = lines[index];
    if (/^### /.test(line)) heading = line.replace(/^###\s+(\d+[a-z]?\.\s+)?/, "");
    if (!line.startsWith("|")) {
      header = [];
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (!header.length) {
      header = cells.map((cell) => cell.toLowerCase());
      index += 1;
      continue;
    }
    const orgAt = header.findIndex((cell) => /^org/.test(cell));
    const idAt = header.findIndex((cell) => /^ids?$/.test(cell) || cell === "finding");
    const verdictAt = header.findIndex((cell) => cell === "verdict");
    if (verdictAt < 0 || idAt < 0) continue;
    const run = orgAt >= 0 ? cells[orgAt] : heading;
    const found = ids(cells[idAt]);
    if (!found.length) continue;
    const said = verdicts(cells[verdictAt]);
    if (!said.length) continue;
    blocks.push({ group, run, ids: found, verdicts: found.map((_, at) => said[Math.min(at, said.length - 1)]), text: cells.slice(0, verdictAt).join(" "), line: index + 1 });
  }
}

// Group rows by run, pick the fleet.json that fits, validate, and label.
const byRun = new Map();
for (const row of blocks) byRun.set(`${row.group}\0${row.run}`, [...(byRun.get(`${row.group}\0${row.run}`) ?? []), row]);
const findingsFile = readJson(join(OUT, "findings.json"));
const known = new Set(findingsFile.orgs.map((org) => org.org));
const accepted = [];
const rejected = [];
for (const [key, rows] of byRun) {
  const [group, run] = key.split("\0");
  const word = run.toLowerCase().replace(/[^a-z0-9 ,-]/g, " ").split(/[ ,]+/).filter(Boolean);
  const orgWord = ALIAS[word[0]] ?? word[0];
  const wantsSpec = word.includes("spec");
  const candidates = fleetRuns(join(corpus, `corpus-${group}`)).filter((path) => relative(corpus, path).toLowerCase().includes(orgWord.slice(0, 5)));
  let best;
  for (const path of candidates) {
    const rel = relative(corpus, path).toLowerCase();
    if (wantsSpec !== (/[/-]spec\b/.test(rel) && !/nospec/.test(rel))) continue;
    const doc = readJson(path);
    const all = rows.flatMap((row) => row.ids.map((id) => ({ id, row })));
    const hits = all.filter(({ id, row }) => {
      const finding = (doc.findings ?? []).find((candidate) => candidate.id === id);
      return finding && overlaps(row.text, finding);
    }).length;
    if (!best || hits > best.hits) best = { path, doc, hits, total: all.length };
  }
  const lockOrg = lock.orgs.find((org) => org.org === orgWord || org.org.startsWith(orgWord.slice(0, 5)));
  const orgId = lockOrg?.org ?? orgWord;
  if (!best || best.hits / best.total < 0.8) {
    rejected.push({ group, run, reason: best ? `${best.hits} of ${best.total} ids fit ${relative(corpus, best.path)}` : "no recorded fleet run found" });
    continue;
  }
  if (known.has(orgId)) {
    rejected.push({ group, run, reason: `org ${orgId} already has labels (the regrade fleet run, or another run of the same org); one entry per org` });
    continue;
  }
  const label = `${orgId}${wantsSpec ? "-spec" : ""}`;
  const trimmed = {
    schema: best.doc.schema,
    surfaces: (best.doc.surfaces ?? []).map(({ id, label: name, judged }) => ({ id, label: name, judged })),
    findings: best.doc.findings.map(({ id, kind, severity, title, detail, operations, surfaces, evidence }) => ({ id, kind, severity, title, detail, operations, surfaces, evidence })),
  };
  mkdirSync(join(OUT, "recorded"), { recursive: true });
  // No machine paths in committed truth: the corpus agents' scratch prefix becomes "corpus/".
  const scrubbed = JSON.parse(JSON.stringify(trimmed).replace(/\/tmp\/lockstep-research\/c2\/corpus-[a-z-]+\//g, "corpus/"));
  write(join(OUT, "recorded", `${label}.fleet.json`), scrubbed);
  const kernel = fromFleetJson(scrubbed);
  const findings = [];
  for (const row of rows) {
    row.ids.forEach((id, at) => {
      const fleetRow = scrubbed.findings.find((candidate) => candidate.id === id);
      if (!fleetRow) return;
      const unit = fleetUnitOf(kernel, fleetRow);
      findings.push({ id, key: `${fleetRow.kind}:${[...(fleetRow.operations ?? [])].sort().join(",")}`, class: CLASS[row.verdicts[at]], verdict: row.verdicts[at], kind: fleetRow.kind, surfaces: fleetRow.surfaces, ...(unit ? { fingerprint: unit.fingerprint, evidenceClass: unit.evidenceClass } : {}), title: fleetRow.title, source: `campaign2/corpus-${group}.md:${row.line}` });
    });
  }
  known.add(orgId);
  accepted.push({ org: orgId, stratum: lockOrg?.stratum ?? "well-known", heldOut: lockOrg?.heldOut ?? false, run: label, recorded: `recorded/${label}.fleet.json`, labeledBy: "corpus agent (campaign2/corpus-" + group + ".md), hand check against SDK source", findings });
}
findingsFile.orgs.push(...accepted);
const tally = (list) => list.reduce((acc, row) => ({ ...acc, [row.class]: (acc[row.class] ?? 0) + 1 }), {});
findingsFile.counts = {
  judged: findingsFile.orgs.reduce((sum, org) => sum + org.findings.length, 0),
  byClass: tally(findingsFile.orgs.flatMap((org) => org.findings)),
  byStratum: Object.fromEntries(["well-known", "buyer"].map((stratum) => [stratum, findingsFile.orgs.filter((org) => org.stratum === stratum).reduce((sum, org) => sum + org.findings.length, 0)])),
  notJudgedStatements: findingsFile.orgs.reduce((sum, org) => sum + (org.notJudged?.length ?? 0), 0),
};
findingsFile.corpusImport = { accepted: accepted.map((org) => `${org.org} (${org.findings.length})`), rejected };
findingsFile.source += "; plus the fleet hand-check tables of campaign2/corpus-*.md matched to the corpus agents' recorded fleet.json runs by bench/truth/import/corpus-fleet.mjs";
write(join(OUT, "findings.json"), findingsFile);
process.stdout.write(`corpus fleet labels: accepted ${accepted.map((org) => `${org.org} ${org.findings.length}`).join(", ")}; rejected ${rejected.length}\n${rejected.map((row) => `  ${row.group} ${row.run}: ${row.reason}`).join("\n")}\n`);
