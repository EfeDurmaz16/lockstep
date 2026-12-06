/**
 * Hand-written targets of the release train (design-pr8 2.10, 3.12). Lockstep cannot regenerate them, so each
 * one gets one issue, kept up to date in place: per operation the ChangeSet's causes reach, the cause and the file
 * and line of every call the SDK makes to it. The SDK is read by PR 4's reader (readSdkIsolated) and joined to the
 * spec through its reference (referenceFromSpec); there is no regex scan.
 *
 * What the SDK still has to do outlives one push: each item is carried in a hidden state line inside the issue
 * and merged with the next run's ChangeSet. An item leaves when a human ticks it, or when the read SDK shows it
 * done (an added operation it now calls, a removed one it no longer calls). No items left: the issue is closed.
 *
 * Failing tests: when PR 5 registers a FailingTestExporter, its tests are listed in the issue (file and text).
 * None is registered in this tree, so the issue carries operation, cause, file and line only (scope cut X12).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { ApiGraph } from "../graph/types.js";
import type { ChangeSet, WireCause } from "../change/model.js";
import { causeSentence } from "../change/render/sentences.js";
import { parseRepo, repoName } from "../github/client.js";
import { oneLine } from "../github/sanitize.js";
import { findIssue, fitBody, marker, upsertIssue, type FoundIssue, type UpsertResult } from "../github/upsert.js";
import { parseOperationKey, type OperationKey } from "../match/key.js";
import { asVerb, matchRoute, routeShape } from "../match/route.js";
import { readSdkIsolated } from "../read/isolate.js";
import type { SdkModel } from "../read/model.js";
import { referenceFromSpec, referenceTable, type ReferenceModel } from "../read/reference.js";
import { specView } from "../read/spec-view.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { TrainTarget } from "./manifest.js";
import type { TargetPlan, TrainContext } from "./plan.js";

/** PR 5's exported failing tests, when that module exists. Called through this type only; PR 5 code is never imported by path. */
export interface FailingTestExport { language: string; file: string; text: string; runsWith: string; operation: OperationKey; cause: string }
export type FailingTestExporter = (set: ChangeSet, sdk: SdkModel, runtime: RuntimeContext) => Promise<FailingTestExport[]>;

export interface ImpactRow {
  operation: OperationKey;
  /** WireCause ids. */
  causes: string[];
  sites: Array<{ file: string; line: number }>;
}

/** Causes a hand-written SDK must act on: a break or a warning. An addition needs nothing from it. */
function actionable(cause: WireCause): boolean {
  return cause.severity !== "info";
}

function shapeOf(operation: OperationKey): string | undefined {
  const parsed = parseOperationKey(operation);
  const verb = parsed ? asVerb(parsed.method) : undefined;
  return parsed && verb ? routeShape(verb, parsed.path) : undefined;
}

/** Every request site of the SDK that sends `operation`: matched through the reference, or by route shape for an operation the reference no longer holds. */
export function sitesOf(sdk: SdkModel, reference: ReferenceModel, operation: OperationKey): Array<{ file: string; line: number }> {
  const table = referenceTable(reference);
  const shape = shapeOf(operation);
  const seen = new Set<string>();
  const out: Array<{ file: string; line: number }> = [];
  for (const fact of sdk.requests) {
    const matched = matchRoute(table, fact.verb, fact.pathTemplate);
    if (!((matched.kind === "match" && matched.value.key === operation) || (shape !== undefined && fact.shape === shape))) continue;
    const at = `${fact.site.file}:${fact.site.line}`;
    if (seen.has(at)) continue;
    seen.add(at);
    out.push({ file: fact.site.file, line: fact.site.line });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Per operation the ChangeSet's causes reach: the causes, and every request site of the SDK that sends it. */
export function handwrittenImpact(set: ChangeSet, sdk: SdkModel, reference: ReferenceModel): ImpactRow[] {
  const byOperation = new Map<OperationKey, string[]>();
  for (const cause of set.causes) {
    if (!actionable(cause)) continue;
    for (const operation of cause.operations) byOperation.set(operation, [...(byOperation.get(operation) ?? []), cause.id]);
  }
  return [...byOperation].sort(([a], [b]) => a.localeCompare(b)).map(([operation, causes]) => ({ operation, causes: [...new Set(causes)].sort(), sites: sitesOf(sdk, reference, operation) }));
}

/* ------------------------------------------------------------------------
 * The issue's carried state.
 * --------------------------------------------------------------------- */

export interface OpenItem {
  /** sha256 over [operation, rule, args], 12 hex: stable across runs and ChangeSets. */
  key: string;
  operation: OperationKey;
  rule: string;
  /** The engine's sentence, as the issue shows it. */
  text: string;
  kind: "added" | "removed" | "changed";
}

const STATE = /<!-- lockstep:train-state ([A-Za-z0-9_-]+) -->/;
const ITEM = /^\s*[-*] \[([ xX])\] .*<!-- lockstep:item ([0-9a-f]{12}) -->\s*$/;

export function itemKey(operation: string, rule: string, args: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify([operation, rule, args])).digest("hex").slice(0, 12);
}

function kindOf(rule: string): OpenItem["kind"] {
  if (/(endpoint|api-path)-added$/.test(rule)) return "added";
  if (/(endpoint|api-path)-removed/.test(rule) || /api-removed/.test(rule)) return "removed";
  return "changed";
}

/** The hidden line that carries the state: base64url, so nothing a spec puts in a name can close the comment. */
export function stateMarker(items: readonly OpenItem[]): string {
  const sorted = [...items].sort((a, b) => a.key.localeCompare(b.key));
  return `<!-- lockstep:train-state ${Buffer.from(JSON.stringify({ v: 1, items: sorted }), "utf8").toString("base64url")} -->`;
}

function isItem(value: unknown): value is OpenItem {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.key === "string" && /^[0-9a-f]{12}$/.test(row.key) && typeof row.operation === "string" && typeof row.rule === "string" && typeof row.text === "string"
    && (row.kind === "added" || row.kind === "removed" || row.kind === "changed");
}

export function readState(body: string | null | undefined): OpenItem[] {
  const raw = STATE.exec(body ?? "")?.[1];
  if (!raw) return [];
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { v?: unknown; items?: unknown };
    return parsed.v === 1 && Array.isArray(parsed.items) ? parsed.items.filter(isItem) : [];
  } catch {
    return [];
  }
}

export function tickedKeys(body: string | null | undefined): Set<string> {
  const keys = new Set<string>();
  for (const line of (body ?? "").split(/\r?\n/)) {
    const match = ITEM.exec(line);
    if (match?.[2] && match[1] !== " ") keys.add(match[2]);
  }
  return keys;
}

export function issueMark(target: TrainTarget): string {
  return marker("train", target.id);
}

/* ------------------------------------------------------------------------
 * The plan.
 * --------------------------------------------------------------------- */

export interface HandwrittenRead {
  sdk?: SdkModel;
  /** Why there is no SDK model. */
  missing?: string;
}

async function readTarget(target: TrainTarget): Promise<HandwrittenRead> {
  if (!target.checkout) return { missing: "no checkout to read: set checkout in the train file to get the file and line of each call" };
  if (!existsSync(target.checkout)) return { missing: `checkout ${target.checkout} does not exist` };
  const result = await readSdkIsolated(target.checkout, { ...(target.language ? { languages: [target.language] } : {}) });
  if (result.model.abstain) return { sdk: result.model, missing: `the reader abstained on ${target.checkout}: ${result.model.abstain.code}` };
  return { sdk: result.model };
}

export function referenceOf(graph: ApiGraph): ReferenceModel {
  return referenceFromSpec(specView(graph));
}

function emptySdk(target: TrainTarget): SdkModel {
  return { schema: "lockstep.sdk-model/v1", source: target.checkout ?? target.repo, label: target.id, kind: "sdk", languages: [], requests: [], methods: [], unread: [], skipped: [], regions: [], graphShare: 0, sites: { graph: 0, package: 0, witnessedUnread: 0 }, producers: [], stats: { files: 0, bytes: 0, ms: 0 }, notes: [] } as SdkModel;
}

export interface IssueInputPlan {
  mark: string;
  title: string;
  body: string;
  labels: string[];
  resolved: boolean;
  found?: FoundIssue;
}

export async function handwrittenPlan(target: TrainTarget, context: TrainContext): Promise<TargetPlan & { issueInput?: IssueInputPlan }> {
  const repo = parseRepo(target.repo);
  const read = await readTarget(target);
  const sdk = read.sdk ?? emptySdk(target);
  const reference = context.headGraph ? referenceOf(context.headGraph) : undefined;
  const impact = reference ? handwrittenImpact(context.set, sdk, reference) : [];
  const causes = new Map(context.set.causes.map((cause) => [cause.id, cause]));
  const scanned = read.sdk !== undefined && !read.missing;
  const siteMap = new Map(impact.map((row) => [row.operation, row.sites]));

  const mark = issueMark(target);
  const labels = [...(target.labels ?? ["lockstep"])];
  const found = context.client.canRead ? await findIssue(context.client, repo, mark, labels) : undefined;
  const carried = readState(found?.existing?.body);
  const ticked = tickedKeys(found?.existing?.body);

  const items = new Map<string, OpenItem>();
  for (const row of impact) {
    for (const id of row.causes) {
      const cause = causes.get(id);
      if (!cause) continue;
      const key = itemKey(row.operation, cause.rule, cause.args);
      items.set(key, { key, operation: row.operation, rule: cause.rule, text: oneLine(causeSentence(cause, context.set.wire)), kind: kindOf(cause.rule) });
    }
  }
  const resolved: Array<{ item: OpenItem; why: string }> = [];
  for (const item of carried) {
    if (!items.has(item.key)) items.set(item.key, item);
  }
  for (const [key, item] of [...items]) {
    if (ticked.has(key)) {
      items.delete(key);
      resolved.push({ item, why: "ticked off in the issue" });
      continue;
    }
    if (!scanned) continue;
    const sites = siteMap.get(item.operation) ?? (reference ? sitesOf(sdk, reference, item.operation) : []);
    if (item.kind === "added" && sites.length) {
      items.delete(key);
      resolved.push({ item, why: "the SDK now calls it" });
    } else if (item.kind === "removed" && !sites.length) {
      items.delete(key);
      resolved.push({ item, why: "the SDK no longer calls it" });
    }
  }
  const open = [...items.values()].sort((a, b) => a.operation.localeCompare(b.operation) || a.key.localeCompare(b.key));
  const tests = context.exporter && read.sdk ? await context.exporter(context.set, read.sdk, context.runtime) : [];
  const lang = target.language ?? "hand-written";
  const title = `Lockstep: ${open.length} API change${open.length === 1 ? "" : "s"} the ${lang} SDK must follow`;
  const lines: string[] = [];
  lines.push(`The API spec changed. This ${lang} SDK is written by hand, so Lockstep lists what it has to follow here and updates this issue in place on every sync.`, "");
  if (context.specUrl) lines.push(`Spec change: ${context.specUrl}`, "");
  if (!scanned) lines.push(`Not read: ${read.missing ?? "the SDK could not be read"}. Items are listed without file and line, and none is closed by a read.`, "");
  if (open.length) {
    lines.push("Tick an item when it is done; Lockstep also drops it when the SDK shows it done.", "");
    for (const item of open) {
      const sites = (siteMap.get(item.operation) ?? []).slice(0, 5).map((site) => `\`${site.file}:${site.line}\``);
      lines.push(`- [ ] \`${oneLine(item.operation)}\`: ${item.text}${sites.length ? ` (${sites.join(", ")})` : scanned && item.kind !== "added" ? " (no call found in the SDK)" : ""} ${`<!-- lockstep:item ${item.key} -->`}`);
    }
    lines.push("");
  } else {
    lines.push("Nothing is left to follow.", "");
  }
  if (tests.length) {
    lines.push(`### Failing tests (${tests.length})`, "");
    for (const test of tests) lines.push(`- \`${test.file}\` (${test.runsWith}): ${oneLine(test.operation)}`);
    lines.push("");
  }
  lines.push(stateMarker(open), mark);
  const body = fitBody(`${lines.join("\n")}\n`);
  const notes = [
    `${open.length} open item${open.length === 1 ? "" : "s"}${carried.length ? `, ${carried.length} carried from earlier runs` : ""}${resolved.length ? `, ${resolved.length} resolved now` : ""}`,
    ...resolved.map((row) => `resolved: ${row.item.operation} ${row.item.rule} (${row.why})`),
    ...(scanned ? [] : [`not read: ${read.missing}`]),
  ];
  // Nothing to follow and no issue open: nothing to send.
  const action: TargetPlan["action"] = found?.existing ? { kind: "update-issue" } : open.length ? { kind: "open-issue" } : { kind: "none", why: "no-change-for-target" };
  return {
    target,
    action,
    changes: [],
    merges: [],
    overwritten: [],
    title,
    body,
    digest: createHash("sha256").update(body).digest("hex").slice(0, 20),
    writes: 0,
    notes,
    issueInput: { mark, title, body, labels, resolved: open.length === 0, ...(found ? { found } : {}) },
  };
}

/** Send the issue: create, edit, close when nothing is left, or nothing when the body is the same. */
export async function applyHandwritten(plan: TargetPlan & { issueInput?: IssueInputPlan }, context: TrainContext): Promise<TargetPlan> {
  const input = plan.issueInput;
  if (!input || plan.action.kind === "none") return plan;
  const before = context.client.planned.length;
  const repo = parseRepo(plan.target.repo);
  const result: UpsertResult = await upsertIssue(context.client, repo, { mark: input.mark, title: input.title, body: input.body, labels: input.labels, resolved: input.resolved }, input.found);
  const action = result.action === "unchanged" ? { kind: "none" as const, why: "up-to-date" as const } : plan.action;
  return {
    ...plan,
    action,
    issue: { action: result.action, ...(result.id !== undefined ? { number: result.id } : {}), ...(result.url ? { url: result.url } : {}) },
    writes: context.client.planned.length - before,
    notes: [...plan.notes, `issue: ${result.action} on ${repoName(repo)}${result.id !== undefined ? ` #${result.id}` : ""}${result.note ? ` (${result.note})` : ""}`],
  };
}
