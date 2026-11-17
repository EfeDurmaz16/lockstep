import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { COMPARE_OPPONENTS, parseCompareSpec, publishedInstall, type CompareFamily, type CompareOpponentId } from "./compare-spec.js";
import { generateSurfaces } from "../../src/generate.js";
import { writeCompareRaw } from "./compare-raw.js";
import { parseOpenApi } from "../../src/parse.js";
import { packageRoot } from "../../src/project.js";

export const FRESH_RULE =
  "Median days from a public API changelog entry to the SDK release that names that change. Pair only when the release notes or version name the change. Fewer than two pairs is no number. Lockstep, raw, and openapi-generator report generate wall-clock on Harbor. GET only.";

export const API_CHANGELOG: Record<CompareOpponentId, { url?: string; note: string }> = {
  "openapi-generator-ts": { note: "generator; no vendor API changelog" },
  "openapi-generator-py": { note: "generator; no vendor API changelog" },
  polar: { url: "https://github.com/polarsource/polar/releases", note: "product releases, not a separate API changelog" },
  openai: { url: "https://platform.openai.com/docs/changelog", note: "platform changelog" },
  cloudflare: { url: "https://developers.cloudflare.com/changelog/", note: "product changelog" },
  anthropic: { url: "https://docs.anthropic.com/en/release-notes/overview", note: "release notes" },
  digitalocean: { url: "https://docs.digitalocean.com/release-notes/", note: "product release notes" },
  stripe: { url: "https://docs.stripe.com/changelog", note: "API changelog" },
  slack: { url: "https://docs.slack.dev/changelog", note: "platform changelog" },
  twilio: { url: "https://www.twilio.com/en-us/changelog", note: "product changelog" },
  octokit: { url: "https://github.blog/changelog/", note: "GitHub product changelog" },
  resend: { url: "https://resend.com/changelog", note: "product changelog" },
  clerk: { url: "https://clerk.com/changelog", note: "product changelog" },
  plaid: { url: "https://plaid.com/docs/changelog/", note: "API changelog" },
  adyen: { url: "https://docs.adyen.com/online-payments/release-notes", note: "API release notes" },
  "raw-fetch": { note: "emitted fetch; no changelog lag" },
  "raw-requests": { note: "emitted requests; no changelog lag" },
  lockstep: { note: "regenerate wall-clock on Harbor, not changelog lag" },
};

const STOP = new Set([
  "about",
  "after",
  "added",
  "changelog",
  "change",
  "changes",
  "docs",
  "fixed",
  "https",
  "notes",
  "release",
  "releases",
  "update",
  "updated",
  "version",
]);

export interface DatedEntry {
  date: string;
  title: string;
  notes?: string;
}

export interface FreshRow {
  opponent: CompareOpponentId;
  family: CompareFamily;
  changelogUrl?: string;
  changelogEntries: number;
  releases: number;
  paired: number;
  medianDays?: number;
  generateMs?: number;
  note: string;
}

export interface FreshReport {
  date: string;
  rule: string;
  rows: FreshRow[];
}

export function tokensOf(title: string): string[] {
  return title
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .filter((word) => word.length >= 5 && !STOP.has(word) && !/^\d+$/.test(word));
}

export function parseDatedEntries(text: string): DatedEntry[] {
  const out: DatedEntry[] = [];
  const seen = new Set<string>();
  const re = /(\d{4}-\d{2}-\d{2})([^\n]{0,160})/g;
  let match = re.exec(text);
  while (match) {
    const date = match[1] ?? "";
    const title = (match[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    const key = `${date}:${title}`;
    if (date && !seen.has(key)) {
      seen.add(key);
      out.push({ date, title: title || date });
    }
    match = re.exec(text);
  }
  return out.slice(0, 40);
}

export function namesChange(entry: DatedEntry, release: DatedEntry): boolean {
  const hay = `${release.title} ${release.notes ?? ""}`.toLowerCase();
  if (hay.includes(entry.date)) return true;
  const version = entry.title.match(/\b\d+\.\d+\.\d+\b/);
  if (version && hay.includes(version[0])) return true;
  const relVersion = release.title.match(/\b\d+\.\d+\.\d+\b/);
  if (relVersion && `${entry.title} ${entry.notes ?? ""}`.includes(relVersion[0])) return true;
  return tokensOf(entry.title).some((token) => hay.includes(token));
}

export function pairLags(api: DatedEntry[], releases: DatedEntry[]): number[] {
  const sorted = [...releases].sort((a, b) => a.date.localeCompare(b.date));
  const lags: number[] = [];
  for (const entry of api) {
    const hit = sorted.find((release) => release.date >= entry.date && namesChange(entry, release));
    if (!hit) continue;
    const days = Math.round((Date.parse(hit.date) - Date.parse(entry.date)) / 86_400_000);
    if (Number.isFinite(days) && days >= 0) lags.push(days);
  }
  return lags;
}

export function median(values: number[]): number | undefined {
  if (values.length < 2) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

async function getText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { accept: "text/html,application/json;q=0.9,*/*;q=0.8", "user-agent": "lockstep/0.1" },
  });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

function githubRepo(repository?: { url?: string; type?: string } | string): string | undefined {
  const url = typeof repository === "string" ? repository : repository?.url;
  if (!url) return undefined;
  const match = url.replace(/^git\+/, "").replace(/\.git$/, "").match(/github\.com[:/]([^/]+\/[^/]+)/i);
  return match?.[1];
}

async function npmReleases(pkg: string): Promise<{ entries: DatedEntry[]; repo?: string }> {
  const packument = JSON.parse(await getText(`https://registry.npmjs.org/${encodeURIComponent(pkg).replace("%2F", "/")}`)) as {
    time?: Record<string, string>;
    repository?: { url?: string } | string;
  };
  const entries = Object.entries(packument.time ?? {})
    .filter(([version]) => version !== "created" && version !== "modified")
    .map(([version, time]) => ({ date: time.slice(0, 10), title: version, notes: version }))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 30);
  return { entries, repo: githubRepo(packument.repository) };
}

async function githubReleases(repo: string): Promise<DatedEntry[]> {
  const text = await getText(`https://api.github.com/repos/${repo}/releases?per_page=15`);
  const rows = JSON.parse(text) as Array<{ tag_name?: string; name?: string; body?: string; published_at?: string }>;
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row.published_at)
    .map((row) => ({
      date: row.published_at!.slice(0, 10),
      title: row.name || row.tag_name || "",
      notes: row.body ?? "",
    }));
}

function harborGenerateMs(root: string): { lockstep: number; raw: number } {
  const spec = readFileSync(join(root, "examples/harbor/openapi.yaml"), "utf8");
  const ir = parseOpenApi("harbor", spec);
  const t0 = performance.now();
  generateSurfaces(ir, { specText: spec });
  const lockstep = Math.round(performance.now() - t0);
  const t1 = performance.now();
  writeCompareRaw(join(tmpdir(), `lockstep-compare-fresh-raw-${Date.now()}`), ir, "ts");
  const raw = Math.round(performance.now() - t1);
  return { lockstep, raw };
}

export async function runCompareFresh(input: { root?: string; fetchLive?: boolean } = {}): Promise<FreshReport> {
  const root = input.root ?? packageRoot();
  const spec = parseCompareSpec(readFileSync(join(root, "docs/compare-spec.md"), "utf8"));
  const live = input.fetchLive !== false;
  const generate = harborGenerateMs(root);
  const rows: FreshRow[] = [];
  for (const opponent of COMPARE_OPPONENTS) {
    const source = API_CHANGELOG[opponent.id];
    const published = publishedInstall(spec.find((row) => row.id === opponent.id)?.command ?? "");
    if (opponent.id === "lockstep") {
      rows.push({
        opponent: opponent.id,
        family: opponent.family,
        changelogEntries: 0,
        releases: 0,
        paired: 0,
        generateMs: generate.lockstep,
        note: `${source.note}; Harbor generate ${generate.lockstep}ms`,
      });
      continue;
    }
    if (opponent.id === "raw-fetch" || opponent.id === "raw-requests") {
      rows.push({
        opponent: opponent.id,
        family: opponent.family,
        changelogEntries: 0,
        releases: 0,
        paired: 0,
        generateMs: generate.raw,
        note: `${source.note}; Harbor emit ${generate.raw}ms`,
      });
      continue;
    }
    if (opponent.id.startsWith("openapi-generator") || !published) {
      rows.push({
        opponent: opponent.id,
        family: opponent.family,
        changelogUrl: source.url,
        changelogEntries: 0,
        releases: 0,
        paired: 0,
        note: source.note,
      });
      continue;
    }
    if (!live) {
      rows.push({
        opponent: opponent.id,
        family: opponent.family,
        changelogUrl: source.url,
        changelogEntries: 0,
        releases: 0,
        paired: 0,
        note: `${source.note}; live fetch skipped`,
      });
      continue;
    }
    try {
      let api: DatedEntry[] = [];
      let note = source.note;
      if (source.url) {
        try {
          api = parseDatedEntries(await getText(source.url));
        } catch (error) {
          api = [];
          note = `${note}; changelog fetch failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      const npm = await npmReleases(published.pkg);
      let releases = npm.entries;
      if (npm.repo) {
        try {
          const gh = await githubReleases(npm.repo);
          if (gh.length) releases = gh;
        } catch {
          // npm times still count as releases; notes stay the version string
        }
      }
      const lags = pairLags(api, releases);
      const mid = median(lags);
      rows.push({
        opponent: opponent.id,
        family: opponent.family,
        changelogUrl: source.url,
        changelogEntries: api.length,
        releases: releases.length,
        paired: lags.length,
        medianDays: mid,
        note: mid === undefined
          ? `${note}; no number (${api.length} changelog dates, ${releases.length} releases, ${lags.length} pairs)`
          : note,
      });
    } catch (error) {
      rows.push({
        opponent: opponent.id,
        family: opponent.family,
        changelogUrl: source.url,
        changelogEntries: 0,
        releases: 0,
        paired: 0,
        note: `${source.note}; fetch failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return { date: new Date().toISOString().slice(0, 10), rule: FRESH_RULE, rows };
}

export function formatCompareFresh(report: FreshReport): string {
  const lines = [
    "# Compare instrument E freshness",
    "",
    `Date ${report.date}. ${report.rule}`,
    "",
    "Pair only when the SDK release notes or version name the API change. A vendor with no public changelog, a changelog that will not parse, or fewer than two pairs prints no number and stays in the table.",
    "",
    "Limits. Dates are ISO YYYY-MM-DD strings on the public page. A pair requires the release title or notes to contain the changelog date, a shared x.y.z version, or a token of five or more letters from the changelog title. Same-day ships score 0. A product changelog is not an API changelog; token overlap can still pair. Pages that will not parse, or fewer than two pairs, stay as no number.",
    "",
    "| Opponent | Family | changelog dates | releases | pairs | median days | note |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const row of report.rows) {
    const days = row.medianDays === undefined ? "no number" : String(row.medianDays);
    lines.push(
      `| ${row.opponent} | ${row.family} | ${row.changelogEntries || ""} | ${row.releases || ""} | ${row.paired || ""} | ${days} | ${row.note} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function writeCompareFresh(root: string, report: FreshReport, dest?: string): string {
  const dir = dest ?? join(root, "experiments/compare/fresh");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(dir, "REPORT.md"), formatCompareFresh(report));
  return dir;
}
