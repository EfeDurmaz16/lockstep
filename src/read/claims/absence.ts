// Absence that needs a proof. "This source does not send POST /v1/x" is a claim only when the
// source is judged, enough of it was read (graph share, or its own answer key read well), the
// region the operation would live in is fully read, no string literal anywhere in the package names
// the operation's path segments, and the source's own answer key (when it ships one) omits it.
// Anything less is "not confirmed absent", never drift. Section 4.3 of the design.
import type { HttpVerb, RouteTable } from "../../match/route.js";
import { compileRoutes } from "../../match/route.js";
import { matchTemplate, type TemplateMatch } from "../../match/template.js";
import { resourceOf } from "../assemble.js";
import type { ReadResult } from "../index.js";
import type { AnswerKey } from "../inputs.js";
import { GRAPH_SHARE_MIN, keyJudges } from "../judge.js";
import { hasNameGuess, type RequestFact } from "../model.js";
import { witnessFor, type LiteralHit } from "./witness.js";

export interface AbsenceProof {
  region: string;
  regionClosed: boolean;
  /** At most 5 kept; empty means no literal names the operation. */
  witness: LiteralHit[];
  manifest: "omits-it" | "lists-it" | "none";
  graphShare: number;
  /** All conditions of section 4.3 hold. */
  proven: boolean;
  /** When not proven: which condition failed first. */
  failed?: "not-judged" | "graph-share" | "region-open" | "witness" | "manifest-lists-it";
}

export interface AbsenceOptions {
  basePaths: readonly string[];
  /** The reference's operations. A literal that is the path of a fact sending one of them exactly (and not this
   *  operation) is that fact's path, not a witness. */
  others?: readonly { method: HttpVerb; path: string }[];
  /** The rows of the answer keys the source ships. The model keeps only the key's counts, so a caller whose model
   *  found a key passes the rows; when the model has a key and no rows are given, nothing is proven. */
  answerKeys?: readonly AnswerKey[];
}

/** How many witness literals a proof keeps as evidence. */
export const WITNESS_KEPT = 5;

/** The region name of an operation whose path starts with a hole: it has no resource. */
const NO_RESOURCE = "(no static segment)";

const KEY_TABLES = new WeakMap<AnswerKey, RouteTable<AnswerKey["operations"][number]>>();

function keyTable(key: AnswerKey): RouteTable<AnswerKey["operations"][number]> {
  let table = KEY_TABLES.get(key);
  if (!table) {
    table = compileRoutes(key.operations.map((row) => ({ method: row.verb, path: row.path, value: row })));
    KEY_TABLES.set(key, table);
  }
  return table;
}

function sends(match: TemplateMatch<unknown> | undefined): boolean {
  return match?.kind === "exact" || match?.kind === "hole-literal";
}

const FACTS_BY_LINE = new WeakMap<ReadResult["model"], Map<string, RequestFact[]>>();

/** Judged facts by every "file:line" they were read at: the sink and each step of the via chain. */
function factsByLine(model: ReadResult["model"]): Map<string, RequestFact[]> {
  let byLine = FACTS_BY_LINE.get(model);
  if (byLine) return byLine;
  byLine = new Map();
  for (const fact of model.requests) {
    if (hasNameGuess(fact)) continue;
    for (const at of [fact.site, ...fact.via.map((step) => step.at)]) {
      const key = `${at.file}:${at.line}`;
      const list = byLine.get(key);
      if (!list) byLine.set(key, [fact]);
      else if (!list.includes(fact)) list.push(fact);
    }
  }
  FACTS_BY_LINE.set(model, byLine);
  return byLine;
}

const OTHER_TABLES = new WeakMap<object, RouteTable<unknown>>();
const SENDS_OTHER = new WeakMap<RouteTable<unknown>, WeakMap<RequestFact, boolean>>();

/** True when the fact sends one of the reference's operations (exact or hole for literal); cached per table. */
function sendsOther(fact: RequestFact, others: readonly { method: HttpVerb; path: string }[], basePaths: readonly string[]): boolean {
  let table = OTHER_TABLES.get(others);
  if (!table) {
    table = compileRoutes<unknown>(others.map((operation) => ({ method: operation.method, path: operation.path, value: operation })), { basePaths });
    OTHER_TABLES.set(others, table);
  }
  let byFact = SENDS_OTHER.get(table);
  if (!byFact) {
    byFact = new WeakMap();
    SENDS_OTHER.set(table, byFact);
  }
  let answer = byFact.get(fact);
  if (answer === undefined) {
    answer = sends(matchTemplate(table, fact.verb, fact.pathTemplate, { basePaths })[0]);
    byFact.set(fact, answer);
  }
  return answer;
}

/**
 * A literal on the line of a read fact is that fact's path, not a witness, when the fact sends a route that is
 * not this operation: one that matches this operation in no way at all (not exact, not a hole for a literal,
 * not the same path with another verb, not nearby), or another reference operation exactly. A fact that sends
 * this operation's path with another verb, or a nearby path, and no reference operation keeps its literal as a
 * witness, so a verb or path that differs is never called absent.
 */
function isOtherOperation(fact: RequestFact, self: RouteTable<unknown>, options: AbsenceOptions): boolean {
  const toSelf = matchTemplate(self, fact.verb, fact.pathTemplate, { basePaths: options.basePaths });
  if (toSelf.length === 0) return true;
  return !sends(toSelf[0]) && options.others !== undefined && sendsOther(fact, options.others, options.basePaths);
}

function manifestOf(operation: { method: HttpVerb; path: string }, keys: readonly AnswerKey[], basePaths: readonly string[]): AbsenceProof["manifest"] {
  // A key with no rows (a stats file's count) lists nothing, so it omits nothing either.
  if (keys.length === 0 || keys.every((key) => key.operations.length === 0)) return "none";
  const listed = keys.some((key) => sends(matchTemplate(keyTable(key), operation.method, operation.path, { basePaths })[0]));
  return listed ? "lists-it" : "omits-it";
}

/** The four-part proof of section 4.3, every part computed so the evidence can show it, the first failure named. */
export function proveAbsence(read: ReadResult, operation: { method: HttpVerb; path: string }, options: AbsenceOptions): AbsenceProof {
  const model = read.model;
  const resource = resourceOf(operation.path, options.basePaths);
  const region = resource || NO_RESOURCE;

  // Region: closed when everything that could hold the operation was read.
  const entry = resource ? model.regions.find((row) => row.region === resource) : undefined;
  const judged = model.requests.filter((fact) => !hasNameGuess(fact));
  const factFiles = new Set(judged.filter((fact) => fact.region === resource).map((fact) => fact.site.file));
  const blind = model.unread.filter((site) => !site.pathPrefix);
  const open =
    (entry !== undefined && !entry.closed) ||
    blind.some((site) => factFiles.has(site.site.file)) ||
    (entry === undefined && blind.length > 0) ||
    // An operation with no resource could be any unread site.
    (!resource && model.unread.length > 0) ||
    model.skipped.length > 0;

  // Witness: literals naming the segments, minus those that are the path of a fact sending another operation.
  const raw = witnessFor(read.witness, operation.path, options.basePaths);
  const byLine = raw.length ? factsByLine(model) : undefined;
  const self = compileRoutes<unknown>([{ method: operation.method, path: operation.path, value: operation }]);
  const hits = raw.filter((hit) => !(byLine?.get(`${hit.at.file}:${hit.at.line}`) ?? []).some((fact) => isOtherOperation(fact, self, options)));

  // Manifest: the source's own answer key. A key the model found whose rows were not given cannot be checked.
  const keys = options.answerKeys ?? [];
  const manifest = manifestOf(operation, keys, options.basePaths);
  const keyUnchecked = model.answerKey !== undefined && !model.answerKey.countOnly && keys.length === 0;

  const keyRead = keyJudges(model);
  let failed: AbsenceProof["failed"];
  if (model.abstain) failed = "not-judged";
  else if (model.graphShare < GRAPH_SHARE_MIN && !keyRead) failed = "graph-share";
  else if (open) failed = "region-open";
  else if (hits.length > 0) failed = "witness";
  else if (manifest === "lists-it" || keyUnchecked) failed = "manifest-lists-it";

  return {
    region,
    regionClosed: !open,
    witness: hits.slice(0, WITNESS_KEPT),
    manifest,
    graphShare: model.graphShare,
    proven: failed === undefined,
    ...(failed ? { failed } : {}),
  };
}
