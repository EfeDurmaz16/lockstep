/**
 * The dashboard issue (design PR 10 sections 3.10 and 4.13): one GitHub issue per repository that lists what the
 * judged report found, by section, with boxes a person ticks to approve a fix, to run again against a sandbox, or to
 * ignore a finding. The next run reads the ticked boxes, acts on them, and rewrites the body. The state (what was seen
 * and when, what was ignored, which fixes are open) rides in the body as one hidden comment.
 *
 * Writes happen only when `write` is true (decision D11): one issue in the repository given, and pull requests
 * through the injected apply function (src/org/fix/apply.ts applyFix; x-cutover wires the real one). A run with
 * nothing new sends 0 writes: the body is compared as GitHub stores it (src/github/upsert.ts sameText).
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { canonicalJson } from "../corpus-registry.js";
import type { GitHubClient, RepoRef } from "../github/client.js";
import { isRecord } from "../source/json.js";
import { BODY_LIMIT, findIssue, fitBody, marker, sameText, upsertIssue, type FoundIssue, type UpsertResult } from "../github/upsert.js";
import type { applyFix, ApplyAction } from "./fix/apply.js";
import type { FixContext } from "./fix/plan.js";
import type { JudgedFinding } from "./judged/types.js";
import { causeLine, DASHBOARD_TITLES, findingSentence, FIX_KIND_NAMES, handEditedLine, healthyLine, notJudgedSentence, openFixLine } from "./report/judged-wording.js";
import type { JudgedReport } from "./report/model.js";

export type DashboardSection = "broken" | "drifting" | "pending-approval" | "open-fixes" | "hand-edited" | "cannot-judge" | "healthy";
export type DashboardCommand = "approve-fix" | "rerun-live" | "ignore-finding";

export interface DashboardItem {
  section: DashboardSection;
  /** A fingerprint, or a surface id. */
  key: string;
  surface: string;
  title: string;
  detail?: string;
  link?: string;
  command?: DashboardCommand;
}

export interface DashboardState {
  schema: "lockstep.dashboard/v1";
  reportDigest: string;
  seen: Record<string, { first: string; last: string; section: DashboardSection }>;
  ignored: Record<string, { at: string; by?: string }>;
  fixes: Record<string, { state: "pending" | "open" | "merged" | "closed"; repo?: string; number?: number; branch?: string }>;
}

/** Filled only inside a project that has PR 8's kit state and rolling pull requests (cut X5); else both sections are left out. */
export interface DashboardExtra {
  handEdited?: Array<{ surface: string; files: number; link?: string }>;
  openFixes?: Array<{ key: string; repo: string; number: number; ageDays: number }>;
}

export type ApplyFix = typeof applyFix;

export interface DashboardRun {
  issue: UpsertResult;
  acted: Array<{ command: DashboardCommand; key: string; result: ApplyAction | "ignored" | "rerun-requested" }>;
}

export const SECTIONS: readonly DashboardSection[] = ["broken", "drifting", "pending-approval", "open-fixes", "hand-edited", "cannot-judge", "healthy"];
export const DASHBOARD_MARK = marker("dashboard");
export const DASHBOARD_LABELS: readonly string[] = ["lockstep"];
/** Items listed per section before the rest is left to report.json. */
export const MAX_SECTION_ITEMS = 60;

const STATE_RE = /<!-- lockstep:dashboard-state ([A-Za-z0-9_-]+) -->/;
const ITEM_RE = /^\s*[-*] \[([ xX])\] .*<!-- lockstep:(approve-fix|rerun-live|ignore-finding)=([^\s>]+) -->\s*$/;
const COMMANDS: readonly DashboardCommand[] = ["approve-fix", "rerun-live", "ignore-finding"];
const EXECUTED = new Set(["executed-wire", "executed-result"]);
const APPROVABLE = new Set(["regeneratePr", "failingTest", "edit"]);

const day = (iso: string): string => iso.slice(0, 10);

/** A key as it can sit inside the item comment: no space, no ">" (a fingerprint or a surface id passes unchanged). */
export function safeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9_./@:#=+-]/g, "_");
}

/** Title text that cannot open or close an HTML comment or tag in Markdown. */
function inline(text: string): string {
  return text.replace(/\s+/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;").trim();
}

function https(link: string | undefined): string | undefined {
  return link && /^https:\/\//i.test(link) ? link : undefined;
}

function pullLink(repo: string, number: number): string {
  return `https://github.com/${repo}/pull/${number}`;
}

/** The sections of design 4.13 from one report and the previous state. A key ignored before stays out of every section. */
export function buildDashboard(report: JudgedReport, previous: DashboardState | undefined, extra: DashboardExtra = {}): { items: DashboardItem[]; state: DashboardState } {
  const date = day(report.generatedAt);
  const ignored = previous?.ignored ?? {};
  // A fix is kept while its finding is in the report; the dashboard does not read the pull request's state.
  const present = new Set(report.findings.map((row) => safeKey(row.finding.fingerprint)));
  const fixes = Object.fromEntries(Object.entries(previous?.fixes ?? {}).filter(([key]) => present.has(key)));
  const items: DashboardItem[] = [];
  const push = (item: DashboardItem): void => {
    const key = safeKey(item.key);
    if (!ignored[key]) items.push({ ...item, key });
  };
  const shown = report.findings.filter((row) => row.disposition === "shown");
  const sentence = new Map(report.findings.map((row) => [safeKey(row.finding.fingerprint), findingSentence(row)]));

  for (const row of shown) {
    const broken = EXECUTED.has(row.finding.evidenceClass);
    push({ section: broken ? "broken" : "drifting", key: row.finding.fingerprint, surface: row.surface, title: findingSentence(row), ...(row.members?.length ? { detail: causeLine(row.members.length) } : {}), ...(broken ? {} : { command: "ignore-finding" as const }) });
  }
  for (const row of shown) {
    const plan = row.fix;
    const state = fixes[safeKey(row.finding.fingerprint)]?.state;
    if (!plan || !APPROVABLE.has(plan.kind) || state === "open" || state === "merged") continue;
    push({ section: "pending-approval", key: row.finding.fingerprint, surface: row.surface, title: `${FIX_KIND_NAMES[plan.kind]}: ${findingSentence(row)}`, command: "approve-fix" });
  }
  for (const [key, fix] of Object.entries(fixes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (fix.state !== "open" || !fix.repo || fix.number === undefined) continue;
    push({ section: "open-fixes", key, surface: fix.repo, title: openFixLine({ title: sentence.get(key) ?? key, repo: fix.repo, number: fix.number }), link: pullLink(fix.repo, fix.number) });
  }
  for (const fix of extra.openFixes ?? []) {
    if (items.some((item) => item.section === "open-fixes" && item.key === safeKey(fix.key))) continue;
    push({ section: "open-fixes", key: fix.key, surface: fix.repo, title: openFixLine({ title: sentence.get(safeKey(fix.key)) ?? fix.key, repo: fix.repo, number: fix.number, ageDays: fix.ageDays }), link: pullLink(fix.repo, fix.number) });
  }
  for (const row of extra.handEdited ?? []) push({ section: "hand-edited", key: row.surface, surface: row.surface, title: handEditedLine(row), ...(https(row.link) ? { link: row.link! } : {}) });

  // Not judged: one line per surface (or per family, for a row about the whole family).
  const unread = new Map<string, { surface: string; sentences: string[]; sandbox: boolean }>();
  for (const row of report.notJudged) {
    const key = row.surface ?? `api:${row.family || "default"}`;
    const group = unread.get(key) ?? { surface: row.surface ?? row.family, sentences: [], sandbox: false };
    const line = notJudgedSentence(row);
    if (!group.sentences.includes(line)) group.sentences.push(line);
    group.sandbox ||= row.code === "needs-sandbox";
    unread.set(key, group);
  }
  for (const [key, group] of unread) {
    push({ section: "cannot-judge", key, surface: group.surface, title: group.sentences[0]!, ...(group.sentences.length > 1 ? { detail: `${group.sentences.length - 1} more reason${group.sentences.length > 2 ? "s" : ""} in report.json.` } : {}), ...(group.sandbox ? { command: "rerun-live" as const } : {}) });
  }

  // Healthy: a family with judged SDKs and no shown finding.
  for (const family of [...new Set(report.matrix.columns.map((column) => column.family))]) {
    const sdks = report.matrix.columns.filter((column) => column.family === family && column.kind === "sdk" && column.judged).length;
    if (!sdks || shown.some((row) => row.family === family)) continue;
    push({ section: "healthy", key: `healthy:${family || "default"}`, surface: family, title: healthyLine({ family, sdks, operations: report.matrix.rows.filter((row) => row.family === family).length }) });
  }

  const ordered = items.sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section));
  const seen: DashboardState["seen"] = {};
  for (const item of ordered) {
    if (seen[item.key]) continue;
    seen[item.key] = { first: previous?.seen[item.key]?.first ?? date, last: date, section: item.section };
  }
  return { items: ordered, state: { schema: "lockstep.dashboard/v1", reportDigest: report.digest, seen, ignored: { ...ignored }, fixes: { ...fixes } } };
}

/** The hidden line that carries the state: canonical JSON, deflated, base64url, so nothing in a key can close the comment. */
export function stateComment(state: DashboardState): string {
  return `<!-- lockstep:dashboard-state ${deflateRawSync(Buffer.from(canonicalJson(state), "utf8"), { level: 9 }).toString("base64url")} -->`;
}


function readState(raw: string): DashboardState | undefined {
  try {
    const value = JSON.parse(inflateRawSync(Buffer.from(raw, "base64url")).toString("utf8")) as unknown;
    if (!isRecord(value) || value.schema !== "lockstep.dashboard/v1" || typeof value.reportDigest !== "string") return undefined;
    if (!isRecord(value.seen) || !isRecord(value.ignored) || !isRecord(value.fixes)) return undefined;
    for (const row of Object.values(value.seen)) if (!isRecord(row) || typeof row.first !== "string" || typeof row.last !== "string" || !SECTIONS.includes(row.section as DashboardSection)) return undefined;
    for (const row of Object.values(value.ignored)) if (!isRecord(row) || typeof row.at !== "string") return undefined;
    for (const row of Object.values(value.fixes)) {
      if (!isRecord(row) || !["pending", "open", "merged", "closed"].includes(String(row.state))) return undefined;
      if (row.repo !== undefined && (typeof row.repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(row.repo))) return undefined;
      if (row.number !== undefined && !Number.isSafeInteger(row.number)) return undefined;
    }
    return value as unknown as DashboardState;
  } catch {
    return undefined;
  }
}

/** The state comment (undefined when it is missing or does not read) and every ticked box with its command. */
export function parseDashboard(body: string | null | undefined): { state?: DashboardState; ticked: Array<{ command: DashboardCommand; key: string }> } {
  const text = body ?? "";
  const raw = STATE_RE.exec(text)?.[1];
  const state = raw ? readState(raw) : undefined;
  const ticked: Array<{ command: DashboardCommand; key: string }> = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = ITEM_RE.exec(line);
    if (!match || match[1] === " ") continue;
    const command = match[2] as DashboardCommand;
    const key = match[3]!;
    if (!COMMANDS.includes(command) || seen.has(`${command}=${key}`)) continue;
    seen.add(`${command}=${key}`);
    ticked.push({ command, key });
  }
  return { ...(state ? { state } : {}), ticked };
}

/** Ignored fingerprints listed in the body, so a broken state comment does not bring them back. */
export const MAX_DURABLE = 100;
const DURABLE_RE = /^ {2}- fingerprint: (lsf_[0-9a-f]{16})$/;

/** The ignore annotations that make the dashboard's ignores last in every report (the dashboard never writes the file). */
function durableLines(state: DashboardState): string[] {
  const keys = Object.keys(state.ignored).filter((key) => key.startsWith("lsf_")).sort().slice(0, MAX_DURABLE);
  if (!keys.length) return [];
  return ["", "<details><summary>" + DASHBOARD_TITLES.durable + "</summary>", "", "```yaml", "version: 1", "annotations:", ...keys.flatMap((key) => [`  - fingerprint: ${key}`, "    reason: intentional"]), "```", "", "</details>"];
}

/** When the state comment does not read: the ignores the body's annotation block still lists. */
function recoveredIgnores(body: string | null | undefined, today: string): DashboardState["ignored"] {
  const out: DashboardState["ignored"] = {};
  for (const line of (body ?? "").split(/\r?\n/)) {
    const key = DURABLE_RE.exec(line.trimEnd())?.[1];
    if (key) out[key] = { at: today };
  }
  return out;
}

/**
 * The issue body: the marker, the state, then the sections in order. Sections with no item are left out. Each section
 * lists at most MAX_SECTION_ITEMS items and the whole body stays under BODY_LIMIT; what does not fit is counted.
 */
export function renderDashboard(
  items: readonly DashboardItem[],
  state: DashboardState,
  meta: { org: string; date: string; reportLink?: string; ticked?: ReadonlyArray<{ command: DashboardCommand; key: string }> },
): string {
  const ticked = new Set((meta.ticked ?? []).map((tick) => `${tick.command}=${tick.key}`));
  const head = [DASHBOARD_MARK, stateComment(state), "", `## ${DASHBOARD_TITLES.title}: ${inline(meta.org)}`, "", `${DASHBOARD_TITLES.intro} ${DASHBOARD_TITLES.report} ${meta.date}${https(meta.reportLink) ? `: ${meta.reportLink}` : ""}.`];
  const tail = durableLines(state);
  const room = BODY_LIMIT - 2_000 - tail.join("\n").length;
  const lines = [...head];
  let size = lines.join("\n").length;
  for (const section of SECTIONS) {
    const rows = items.filter((item) => item.section === section);
    if (!rows.length) continue;
    const title = ["", `### ${DASHBOARD_TITLES.sections[section]} (${rows.length})`, ""];
    lines.push(...title);
    size += title.join("\n").length + 1;
    let listed = 0;
    for (const item of rows) {
      const link = https(item.link) ? ` ([open](${item.link}))` : "";
      const box = item.command ? `- [${ticked.has(`${item.command}=${item.key}`) ? "x" : " "}] ` : "- ";
      const tag = item.command ? ` <!-- lockstep:${item.command}=${item.key} -->` : "";
      const entry = [`${box}${inline(item.title)}${link}${item.command ? ` (${DASHBOARD_TITLES.commands[item.command]})` : ""}${tag}`, ...(item.detail ? [`  ${inline(item.detail)}`] : [])].join("\n");
      if (listed >= MAX_SECTION_ITEMS || size + entry.length + 1 > room) break;
      lines.push(entry);
      size += entry.length + 1;
      listed += 1;
    }
    if (listed < rows.length) {
      const more = `- ${DASHBOARD_TITLES.more(rows.length - listed)}`;
      lines.push(more);
      size += more.length + 1;
    }
  }
  return `${[...lines, ...tail].join("\n")}\n`;
}

/** The repository a fix for one finding goes to: the surface's own repository when the inventory names one, else the dashboard's. */
function targetRepo(finding: JudgedFinding, report: JudgedReport, context: FixContext, fallback: RepoRef): RepoRef {
  const inventories = [context.inventory, report.facts.inventory];
  for (const inventory of inventories) {
    for (const family of inventory.apis) {
      const surface = family.surfaces.find((row) => row.id === finding.surface);
      if (surface?.repo.owner && surface.repo.name) return { owner: surface.repo.owner, repo: surface.repo.name };
    }
  }
  return fallback;
}

/** What upsertIssue would do, without sending anything. */
function dryRun(client: GitHubClient, found: FoundIssue | undefined, title: string, body: string): UpsertResult {
  const existing = found?.existing;
  if (existing) return sameText(existing.body, body) && existing.title === title ? { action: "unchanged", id: existing.number, ...(existing.html_url ? { url: existing.html_url } : {}) } : { action: "would-update", id: existing.number, ...(existing.html_url ? { url: existing.html_url } : {}) };
  return { action: client.canRead ? "would-create" : "would-write" };
}

/**
 * Finds the one dashboard issue, acts on its ticked boxes, and rewrites it. `apply` has applyFix's signature and is
 * injected (design 3.10 named no such option; x-cutover passes src/org/fix/apply.ts applyFix). A tick whose action
 * was only planned (a dry run) stays ticked, so it is acted on by the run that writes.
 */
export async function runDashboard(
  report: JudgedReport,
  github: GitHubClient,
  repo: RepoRef,
  options: { write: boolean; fixContext: FixContext; apply: ApplyFix; extra?: DashboardExtra; reportLink?: string },
): Promise<DashboardRun> {
  const found = await findIssue(github, repo, DASHBOARD_MARK, DASHBOARD_LABELS);
  const parsed = parseDashboard(found?.existing?.body);
  const today = day(report.generatedAt);
  const ignored: DashboardState["ignored"] = { ...(parsed.state?.ignored ?? recoveredIgnores(found?.existing?.body, today)) };
  const fixes: DashboardState["fixes"] = { ...(parsed.state?.fixes ?? {}) };
  const acted: DashboardRun["acted"] = [];
  const keep: Array<{ command: DashboardCommand; key: string }> = [];
  const known = new Set(buildDashboard(report, undefined, options.extra).items.filter((item) => item.command).map((item) => `${item.command}=${item.key}`));

  for (const tick of parsed.ticked) {
    // A box is acted on only when its key is one this report can show; anything else in an edited body is left alone.
    if (tick.command !== "approve-fix" && !known.has(`${tick.command}=${tick.key}`)) {
      acted.push({ ...tick, result: { action: "skipped", why: "no such item in this report" } });
      continue;
    }
    if (tick.command === "ignore-finding") {
      ignored[tick.key] = ignored[tick.key] ?? { at: today };
      acted.push({ ...tick, result: "ignored" });
      continue;
    }
    if (tick.command === "rerun-live") {
      // The dashboard holds no sandbox URL: the box stays ticked until a run given one reads the surface.
      acted.push({ ...tick, result: "rerun-requested" });
      keep.push(tick);
      continue;
    }
    const finding = report.findings.find((row) => row.disposition === "shown" && safeKey(row.finding.fingerprint) === tick.key);
    const state = fixes[tick.key]?.state;
    if (!finding?.fix || !APPROVABLE.has(finding.fix.kind)) {
      acted.push({ ...tick, result: { action: "skipped", why: finding ? "the finding has no fix that opens a pull request" : "the finding is not shown in this report" } });
      continue;
    }
    if (state === "open" || state === "merged") {
      acted.push({ ...tick, result: { action: "skipped", why: `the fix is already ${state}` } });
      continue;
    }
    let result: ApplyAction;
    try {
      result = await options.apply(finding, finding.fix, github, targetRepo(finding, report, options.fixContext, repo), { write: options.write });
    } catch (error) {
      result = { action: "skipped", why: error instanceof Error ? error.message : String(error) };
    }
    acted.push({ ...tick, result });
    if (result.action === "pr-opened" || result.action === "pr-updated" || result.action === "pr-unchanged") {
      fixes[tick.key] = { state: "open", repo: result.repo, ...(result.number !== undefined ? { number: result.number } : {}), branch: result.branch };
    } else if (result.action === "issue-opened" || result.action === "issue-updated" || result.action === "issue-unchanged") {
      fixes[tick.key] = { state: "open", repo: result.repo, ...(result.number !== undefined ? { number: result.number } : {}) };
    } else {
      keep.push(tick);
    }
  }

  const previous: DashboardState = { schema: "lockstep.dashboard/v1", reportDigest: parsed.state?.reportDigest ?? "", seen: parsed.state?.seen ?? {}, ignored, fixes };
  const { items, state } = buildDashboard(report, previous, options.extra);
  const body = fitBody(renderDashboard(items, state, { org: report.facts.inventory.org, date: today, ...(options.reportLink ? { reportLink: options.reportLink } : {}), ticked: keep }));
  const title = `${DASHBOARD_TITLES.title}: ${report.facts.inventory.org}`;
  const issue = options.write ? await upsertIssue(github, repo, { mark: DASHBOARD_MARK, title, body, labels: [...DASHBOARD_LABELS] }, found) : dryRun(github, found, title, body);
  return { issue, acted };
}
