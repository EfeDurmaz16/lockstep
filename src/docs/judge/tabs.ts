// Tab consistency (design PR 9 section 4.5, stage E1). Needs no spec: the tabs of one example group describe one
// request, so when they disagree the page contradicts itself and the rule fixes blame on the docs.
//   wire members: method equal; path equal after hole normalization; query name set equal; top-level body field
//     name set equal; literal values equal where both sides hold a literal (a hole on either side compares equal).
//   sdk members: named keys, folded to one case style, are a subset of the canonical request's query and body
//     names plus its path holes; literal values equal for equal keys.
//   out-of-scope languages (no LanguageId): a lexical scan of quoted keys before ":", "=>" or "=", the same subset
//     rule; an issue from it is static-lexical at severity low.
import type { Evidence } from "../../findings/types.js";
import type { CliCall, DocBlock, DocValue, ExampleGroup, SdkCall, WireCall } from "../types.js";
import { cleanDocPath, isDocPlaceholder, isValuePlaceholder, levenshtein } from "../names.js";
import { operationFor } from "../bind.js";
import { parseOperationKey } from "../../match/key.js";
import { blockEvidence } from "./common.js";
import type { DocsIssue, Judge, JudgeInput, Observation } from "./types.js";

/** snake, camel and Pascal spellings of one name compare equal. */
export function foldKey(name: string): string {
  return name.replace(/[-_\s]/g, "").toLowerCase();
}

function viaRank(via: string): number {
  if (via === "curl") return 0;
  if (via === "http") return 1;
  if (via.startsWith("reader:")) return 2;
  return 3;
}

/** The path with every hole or placeholder segment as "{}", for comparison. */
function normalizePath(path: string): string {
  return cleanDocPath(path)
    .split("/")
    .map((segment) => decodeURIComponentSafe(segment))
    .map((segment) => (segment.startsWith("{") || isDocPlaceholder(segment) || /@hole/.test(segment) ? "{}" : segment.replace(/^(?::[A-Za-z_]\w*|\{[^}]+\}|<[^>]+>)/, "{}")))
    .join("/");
}

/**
 * Two paths agree when they have the same segments, where a hole on either side stands for any value: the curl tab
 * writes /batches/<batch_job_id>:cancel and a generated tab writes the spec example /batches/id:cancel, and both
 * send the same request. A hole that starts a segment ("{}:cancel") matches a segment with the same rest.
 */
export function pathsAgree(a: string, b: string): boolean {
  const left = normalizePath(a).split("/");
  const right = normalizePath(b).split("/");
  if (left.length !== right.length) return false;
  return left.every((segment, i) => {
    const other = right[i]!;
    if (segment === other) return true;
    const holeRest = (text: string): string | undefined => (text.startsWith("{}") ? text.slice(2) : undefined);
    const mine = holeRest(segment);
    const theirs = holeRest(other);
    if (mine !== undefined && theirs !== undefined) return mine === theirs;
    // The value a hole stands for holds no ":" (that starts a custom method, /jobs/{id}:cancel), so a whole-segment
    // hole is not /jobs/id:cancel.
    const fills = (rest: string, literal: string): boolean => literal.endsWith(rest) && /^[^:/]+$/.test(literal.slice(0, literal.length - rest.length));
    if (mine !== undefined) return fills(mine, other);
    if (theirs !== undefined) return fills(theirs, segment);
    return false;
  });
}

/** The names a path's holes give ("{email_id}" -> email_id, ":id" -> id, "<ORDER_ID>" -> ORDER_ID). */
function pathHoleNames(path: string): string[] {
  return cleanDocPath(path)
    .split("/")
    .filter((segment) => segment.startsWith("{") || isDocPlaceholder(segment))
    .map((segment) => segment.replace(/^[{:<$[%]+|[}>\]%]+$/g, "").replace(/^\{|\}$/g, ""));
}

/**
 * A literal as text. A query string is always text, so 10, "10" and true, "true" compare equal: an SDK that
 * passes limit=10 and a curl tab that writes ?limit=10 send the same request.
 */
function literalOf(value: DocValue | true | undefined): string | undefined {
  if (value === undefined || value === true) return undefined;
  if (value.t !== "lit" || isValuePlaceholder(value.v)) return undefined;
  // curl -F file=@<path>: a file the reader picks, never a value to compare.
  if (typeof value.v === "string" && value.v.startsWith("@")) return undefined;
  return JSON.stringify(value.v);
}

/** Two literals compare as text (see literalOf). */
function sameLiteral(a: string, b: string): boolean {
  const text = (value: string): string => {
    const parsed: unknown = JSON.parse(value);
    return String(parsed);
  };
  return text(a) === text(b);
}

/** Every key name inside a value, nested objects and array items included. */
function nestedKeys(value: DocValue, out: Set<string>): void {
  if (value.t === "obj") for (const [key, field] of value.fields) {
    out.add(foldKey(key));
    nestedKeys(field, out);
  }
  if (value.t === "arr") for (const item of value.items) nestedKeys(item, out);
}

/** Template parameter names of an operation key ("DELETE /api-keys/{api_key_id}" -> api_key_id). */
function templateNames(operation: string | undefined): string[] {
  const parsed = operation ? parseOperationKey(operation) : undefined;
  return parsed ? [...parsed.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!) : [];
}

/** A variable an example passes whole (a dict named params, an options object): a container, not a field. */
const CONTAINER_NAMES = /^(params|parameters|options|opts|request|req|payload|body|data|kwargs|args|config|input)$/i;

function bodyEntries(call: WireCall): Array<[string, DocValue]> {
  if (!call.body) return [];
  if (call.body.value.t === "obj") return call.body.value.fields;
  return call.body.fields.map((name): [string, DocValue] => [name, { t: "hole", hole: -1 }]);
}

interface Member {
  block: DocBlock;
  label: string;
}

function labelOf(block: DocBlock): string {
  return block.anchor.tab?.label ?? block.title ?? block.lang ?? block.id;
}

function sameSet(a: readonly string[], b: readonly string[]): { missing: string[]; extra: string[] } {
  const left = new Set(a);
  const right = new Set(b);
  return { missing: [...left].filter((name) => !right.has(name)), extra: [...right].filter((name) => !left.has(name)) };
}

/** Quoted keys before ":", "=>" or "=" in code no lowering reads. */
export function lexicalKeys(code: string): string[] {
  const out = new Set<string>();
  for (const match of code.matchAll(/["']([A-Za-z_][\w.-]*)["']\s*(?::(?!:)|=>|=(?!=))/g)) out.add(match[1]!);
  return [...out];
}

const HEADERISH = /^(content-type|accept|authorization|user-agent|x-[\w-]+|idempotency-key|bearer|basic|api[-_]?key|token|method|url|uri|headers|body|json|data|params|query)$/i;

export const tabsJudge: Judge = {
  id: "tabs",
  async run(input: JudgeInput): Promise<Observation> {
    const observation: Observation = { judge: "tabs", judged: [], notJudged: [], issues: [], claims: [] };
    for (const group of input.model.groups) {
      // Members that bind one by one to different spec operations are examples of several operations kept in one
      // container (v1 fixture: a list, a get and a CLI send in one <RequestExample>), not tabs of one request.
      if (input.spec && operationsOf(group, input.spec.view, input.model).size > 1) continue;
      // Fences grouped only because they sit together are compared only among the members that bind, each on its
      // own, to one and the same operation, and only when two or more do. A member that binds to nothing (a PHP or
      // Ruby SDK call no reader resolves, a CLI line with no --cli source) is not shown to be a tab of that request:
      // it is not compared, and it no longer keeps its bound neighbours from being compared (Resend .md pages,
      // where every group carries such tabs, compared 1 group of 60).
      if (group.source === "adjacent-fences") {
        if (!input.spec) continue;
        const view = input.spec.view;
        const bound = group.requests.filter((block) => operationsOf({ ...group, requests: [block] }, view, input.model).size === 1);
        if (bound.length < 2 || operationsOf({ ...group, requests: bound }, view, input.model).size !== 1) continue;
        judgeGroup({ ...group, requests: bound }, observation);
        continue;
      }
      judgeGroup(group, observation);
    }
    return observation;
  },
};

/**
 * The spec operations the request members of a group bind to one by one. Blocks grouped only because they sit
 * next to each other (adjacent fences) can be examples of different operations; such a group is not tabs of one
 * request and is not compared. Since fix-review this holds for every group source: a code group whose members each
 * bind cleanly to a different operation is a set of examples, and the v1 controls pinned that as correct.
 */
function operationsOf(group: ExampleGroup, view: NonNullable<JudgeInput["spec"]>["view"], model?: Pick<JudgeInput["model"], "idSlots">): Set<string> {
  const context = { table: view.table, basePaths: view.basePaths, ...(model?.idSlots ? { idSlots: new Set(model.idSlots) } : {}) };
  const out = new Set<string>();
  for (const block of group.requests) {
    for (const call of block.lowered) {
      let operation: string | undefined;
      if (call.kind === "wire") operation = operationFor(call.method, call.path, block, context);
      if ((call.kind === "sdk" || call.kind === "cli") && call.resolved?.operation) {
        const parsed = parseOperationKey(call.resolved.operation);
        operation = parsed ? operationFor(parsed.method, parsed.path, undefined, context) : undefined;
      }
      if (operation) out.add(operation);
    }
  }
  return out;
}


function judgeGroup(group: ExampleGroup, observation: Observation): void {
  if (group.requests.length < 2) return;
  // A language that appears more than once in one group is a set of variants (stream and non-stream, sync and
  // async), not tabs of one request: those members are not compared, and a group with two canonical candidates
  // is not compared at all.
  // Two curl members are two curl examples whatever their titles say (Resend's update-thread: "cURL" and "Restore a
  // trashed thread"), so a request syntax counts as one language here.
  const variantKey = (block: DocBlock): string => {
    const wire = block.lowered.find((item): item is WireCall => item.kind === "wire");
    return wire?.via === "curl" ? "\u0000curl" : labelOf(block).toLowerCase();
  };
  const perLabel = new Map<string, number>();
  for (const block of group.requests) perLabel.set(variantKey(block), (perLabel.get(variantKey(block)) ?? 0) + 1);
  const variant = (block: DocBlock): boolean => (perLabel.get(variantKey(block)) ?? 0) > 1;
  const wires = group.requests.flatMap((block) => block.lowered.filter((item): item is WireCall => item.kind === "wire").slice(0, 1).map((call) => ({ block, call })));
  if (!wires.length) return;
  const canonical = [...wires].sort((a, b) => viaRank(a.call.via) - viaRank(b.call.via))[0]!;
  if (variant(canonical.block)) return;
  const base: Member = { block: canonical.block, label: labelOf(canonical.block) };
  const baseQuery = canonical.call.query.map(([name]) => name);
  const baseBody = bodyEntries(canonical.call);
  const allowed = new Map<string, DocValue | undefined>();
  for (const [name, value] of canonical.call.query) allowed.set(foldKey(name), value);
  for (const [name, value] of baseBody) allowed.set(foldKey(name), value);
  for (const name of pathHoleNames(canonical.call.path)) allowed.set(foldKey(name), undefined);
  // A concrete id in the canonical path ("/api-keys/b6d2...") stands for the bound operation's template names.
  for (const name of templateNames(group.operation)) if (!allowed.has(foldKey(name))) allowed.set(foldKey(name), undefined);
  const pathSegments = new Set(cleanDocPath(canonical.call.path).split("/").filter(Boolean).map((segment) => decodeURIComponentSafe(segment)));
  const nested = new Set<string>();
  for (const [, value] of baseBody) nestedKeys(value, nested);
  const headerNames = new Set(canonical.call.headers.map(([name]) => foldKey(name)));
  // A canonical body that is not an object (Resend's PATCH /contacts/{id}/topics sends a bare array) names no
  // fields, so an SDK argument that becomes that whole body (topics) has no name to match: it is not compared.
  const unnamedBody = canonical.call.body !== undefined && canonical.call.body.value.t !== "obj";

  // Severity: a method, path or value that differs is medium; a name present on one side only is low (a tab that
  // also sets an optional field still sends a valid request); an unbound group is low throughout, since nothing
  // says its members describe one operation.
  const issue = (member: Member, found: string, expected: string, evidence: Evidence[], weak = false): void => {
    const done: DocsIssue = {
      kind: "tab-mismatch",
      blocks: [base.block.id, member.block.id],
      ...(group.operation ? { operation: group.operation } : {}),
      found: `${member.label}: ${found}`,
      expected: `${base.label}: ${expected}`,
      evidence,
      blame: "docs",
      severity: weak || !group.operation ? "low" : "medium",
    };
    observation.issues.push(done);
  };
  observation.judged.push(base.block.id);

  for (const block of group.requests) {
    if (block.id === base.block.id) continue;
    if (variant(block)) {
      observation.notJudged.push({ block: block.id, reason: "not-lowered", detail: "one of several variants of the same language in this group" });
      continue;
    }
    const member: Member = { block, label: labelOf(block) };
    const evidence = (klass: Evidence["class"]) => [blockEvidence(base.block, klass), blockEvidence(block, klass)];
    const wire = block.lowered.find((item): item is WireCall => item.kind === "wire");
    const sdk = block.lowered.find((item): item is SdkCall => item.kind === "sdk");
    // A tab whose first call goes to another host (an SDK sample that first downloads an image) is not the request.
    if (wire && wire.host && canonical.call.host && wire.host.toLowerCase() !== canonical.call.host.toLowerCase()) {
      observation.notJudged.push({ block: block.id, reason: "not-lowered", detail: `its first request goes to ${wire.host}, not ${canonical.call.host}` });
      continue;
    }
    if (wire) {
      observation.judged.push(block.id);
      if (wire.method.toUpperCase() !== canonical.call.method.toUpperCase()) issue(member, `method ${wire.method.toUpperCase()}`, `method ${canonical.call.method.toUpperCase()}`, evidence("static-resolved"));
      if (!pathsAgree(wire.path, canonical.call.path)) issue(member, `path ${cleanDocPath(wire.path)}`, `path ${cleanDocPath(canonical.call.path)}`, evidence("static-resolved"));
      const query = sameSet(baseQuery, wire.query.map(([name]) => name));
      for (const name of query.extra) issue(member, `query ${name}`, `no query ${name}`, evidence("static-resolved"), !nearMiss(foldKey(name), baseQuery.map(foldKey)));
      for (const name of query.missing) issue(member, `no query ${name}`, `query ${name}`, evidence("static-resolved"), true);
      const body = sameSet(baseBody.map(([name]) => name), bodyEntries(wire).map(([name]) => name));
      for (const name of body.extra) issue(member, `body field ${name}`, `no body field ${name}`, evidence("static-resolved"), !nearMiss(foldKey(name), baseBody.map(([base]) => foldKey(base))));
      for (const name of body.missing) issue(member, `no body field ${name}`, `body field ${name}`, evidence("static-resolved"), true);
      const values = new Map<string, DocValue>([...wire.query, ...bodyEntries(wire)]);
      for (const [name, value] of [...canonical.call.query, ...baseBody]) {
        const mine = literalOf(values.get(name));
        const theirs = literalOf(value);
        if (mine !== undefined && theirs !== undefined && !sameLiteral(mine, theirs)) issue(member, `${name} = ${mine}`, `${name} = ${theirs}`, evidence("static-resolved"));
      }
      continue;
    }
    if (sdk) {
      observation.judged.push(block.id);
      for (const [name, value] of Object.entries(sdk.named)) {
        const key = foldKey(name);
        if (!allowed.has(key)) {
          if (CONTAINER_NAMES.test(name) && value.t !== "lit") continue;
          // An SDK argument the client sends as a header (accepts= becomes "Accepts: text/event-stream").
          if (headerNames.has(key)) continue;
          if (unnamedBody && value.t !== "lit") continue;
          // The SDK passes the id the curl tab writes into its path.
          const mine = literalOf(value);
          if (mine !== undefined && pathSegments.has(String(JSON.parse(mine)))) continue;
          // A near miss of a request name is a misspelling (medium); any other extra name is low.
          issue(member, `argument ${name}`, `no ${name} in the request`, evidence("static-resolved"), !nearMiss(key, allowed.keys()));
          continue;
        }
        const mine = literalOf(value);
        const theirs = literalOf(allowed.get(key));
        if (mine !== undefined && theirs !== undefined && !sameLiteral(mine, theirs)) issue(member, `${name} = ${mine}`, `${name} = ${theirs}`, evidence("static-resolved"));
      }
      continue;
    }
    const cli = block.lowered.find((item): item is CliCall => item.kind === "cli");
    if (cli?.resolved?.operation) {
      // A CLI tab (resolved through --cli-source to this operation): a flag whose name folds to a request name is
      // compared by value. A flag the request lacks is not reported, since a CLI has flags of its own (--json,
      // --yes, --profile) that are no API field.
      observation.judged.push(block.id);
      for (const [flag, value] of cli.flags) {
        if (value === true) continue;
        const key = foldKey(flag.replace(/^-+/, "").replace(/^no-/, ""));
        if (!allowed.has(key)) continue;
        // A JSON value on a flag goes through the CLI's own code (resend-cli hands --column-map to the SDK, which
        // renames its keys), so only a plain scalar is compared.
        if (value.t === "lit" && typeof value.v === "string" && /^\s*[[{]/.test(value.v)) continue;
        const mine = literalOf(value);
        const theirs = literalOf(allowed.get(key));
        if (mine !== undefined && theirs !== undefined && !sameLiteral(mine, theirs)) issue(member, `${flag} ${mine}`, `${flag.replace(/^-+/, "")} = ${theirs}`, evidence("static-resolved"));
      }
      continue;
    }
    if (block.language === undefined && block.lowered.some((item) => item.kind === "none" && item.reason === "language-out-of-scope")) {
      observation.judged.push(block.id);
      for (const name of lexicalKeys(block.code)) {
        const key = foldKey(name);
        if (allowed.has(key) || nested.has(key) || headerNames.has(key) || HEADERISH.test(name)) continue;
        issue(member, `key ${name}`, `no ${name} in the request`, evidence("static-lexical"), true);
      }
      continue;
    }
    observation.notJudged.push({ block: block.id, reason: "not-lowered" });
  }
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** A name within edit distance 2 (and under a third of its length) of another name: a likely misspelling. */
function nearMiss(name: string, others: Iterable<string>): boolean {
  for (const other of others) {
    if (other === name) continue;
    const distance = levenshtein(name, other);
    if (distance <= 2 && distance * 3 <= Math.max(name.length, other.length)) return true;
  }
  return false;
}
