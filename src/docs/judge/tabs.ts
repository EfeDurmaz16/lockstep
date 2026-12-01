// Tab consistency (design PR 9 section 4.5, stage E1). Needs no spec: the tabs of one example group describe one
// request, so when they disagree the page contradicts itself and the rule fixes blame on the docs.
//   wire members: method equal; path equal after hole normalization; query name set equal; top-level body field
//     name set equal; literal values equal where both sides hold a literal (a hole on either side compares equal).
//   sdk members: named keys, folded to one case style, are a subset of the canonical request's query and body
//     names plus its path holes; literal values equal for equal keys.
//   out-of-scope languages (no LanguageId): a lexical scan of quoted keys before ":", "=>" or "=", the same subset
//     rule; an issue from it is static-lexical at severity low.
import type { Evidence } from "../../findings/types.js";
import type { DocBlock, DocValue, ExampleGroup, SdkCall, WireCall } from "../types.js";
import { cleanDocPath, isDocPlaceholder, isValuePlaceholder } from "../names.js";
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
    .map((segment) => (segment.startsWith("{") || isDocPlaceholder(segment) || /@hole/.test(segment) ? "{}" : segment))
    .join("/");
}

/** The names a path's holes give ("{email_id}" -> email_id, ":id" -> id, "<ORDER_ID>" -> ORDER_ID). */
function pathHoleNames(path: string): string[] {
  return cleanDocPath(path)
    .split("/")
    .filter((segment) => segment.startsWith("{") || isDocPlaceholder(segment))
    .map((segment) => segment.replace(/^[{:<$[%]+|[}>\]%]+$/g, "").replace(/^\{|\}$/g, ""));
}

function literalOf(value: DocValue | true | undefined): string | undefined {
  if (value === undefined || value === true) return undefined;
  if (value.t !== "lit" || isValuePlaceholder(value.v)) return undefined;
  return JSON.stringify(value.v);
}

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
      if (group.source === "adjacent-fences" && input.spec && operationsOf(group, input.spec.view).size > 1) continue;
      judgeGroup(group, observation);
    }
    return observation;
  },
};

/**
 * The spec operations the request members of a group bind to one by one. Blocks grouped only because they sit
 * next to each other (adjacent fences) can be examples of different operations; such a group is not tabs of one
 * request and is not compared. Platform tabs and code groups are always compared: there a tab that names another
 * operation is the drift.
 */
function operationsOf(group: ExampleGroup, view: NonNullable<JudgeInput["spec"]>["view"]): Set<string> {
  const context = { table: view.table, basePaths: view.basePaths };
  const out = new Set<string>();
  for (const block of group.requests) {
    for (const call of block.lowered) {
      let operation: string | undefined;
      if (call.kind === "wire") operation = operationFor(call.method, call.path, block, context);
      if (call.kind === "sdk" && call.resolved?.operation) {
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
  const wires = group.requests.flatMap((block) => block.lowered.filter((item): item is WireCall => item.kind === "wire").slice(0, 1).map((call) => ({ block, call })));
  if (!wires.length) return;
  const canonical = [...wires].sort((a, b) => viaRank(a.call.via) - viaRank(b.call.via))[0]!;
  const base: Member = { block: canonical.block, label: labelOf(canonical.block) };
  const baseQuery = canonical.call.query.map(([name]) => name);
  const baseBody = bodyEntries(canonical.call);
  const allowed = new Map<string, DocValue | undefined>();
  for (const [name, value] of canonical.call.query) allowed.set(foldKey(name), value);
  for (const [name, value] of baseBody) allowed.set(foldKey(name), value);
  for (const name of pathHoleNames(canonical.call.path)) allowed.set(foldKey(name), undefined);
  const headerNames = new Set(canonical.call.headers.map(([name]) => foldKey(name)));

  const issue = (member: Member, found: string, expected: string, evidence: Evidence[], lexical = false): void => {
    const done: DocsIssue = {
      kind: "tab-mismatch",
      blocks: [base.block.id, member.block.id],
      ...(group.operation ? { operation: group.operation } : {}),
      found: `${member.label}: ${found}`,
      expected: `${base.label}: ${expected}`,
      evidence,
      blame: "docs",
      severity: lexical ? "low" : "medium",
    };
    observation.issues.push(done);
  };
  observation.judged.push(base.block.id);

  for (const block of group.requests) {
    if (block.id === base.block.id) continue;
    const member: Member = { block, label: labelOf(block) };
    const evidence = (klass: Evidence["class"]) => [blockEvidence(base.block, klass), blockEvidence(block, klass)];
    const wire = block.lowered.find((item): item is WireCall => item.kind === "wire");
    const sdk = block.lowered.find((item): item is SdkCall => item.kind === "sdk");
    if (wire) {
      observation.judged.push(block.id);
      if (wire.method.toUpperCase() !== canonical.call.method.toUpperCase()) issue(member, `method ${wire.method.toUpperCase()}`, `method ${canonical.call.method.toUpperCase()}`, evidence("static-resolved"));
      if (normalizePath(wire.path) !== normalizePath(canonical.call.path)) issue(member, `path ${cleanDocPath(wire.path)}`, `path ${cleanDocPath(canonical.call.path)}`, evidence("static-resolved"));
      const query = sameSet(baseQuery, wire.query.map(([name]) => name));
      for (const name of query.extra) issue(member, `query ${name}`, `no query ${name}`, evidence("static-resolved"));
      for (const name of query.missing) issue(member, `no query ${name}`, `query ${name}`, evidence("static-resolved"));
      const body = sameSet(baseBody.map(([name]) => name), bodyEntries(wire).map(([name]) => name));
      for (const name of body.extra) issue(member, `body field ${name}`, `no body field ${name}`, evidence("static-resolved"));
      for (const name of body.missing) issue(member, `no body field ${name}`, `body field ${name}`, evidence("static-resolved"));
      const values = new Map<string, DocValue>([...wire.query, ...bodyEntries(wire)]);
      for (const [name, value] of [...canonical.call.query, ...baseBody]) {
        const mine = literalOf(values.get(name));
        const theirs = literalOf(value);
        if (mine !== undefined && theirs !== undefined && mine !== theirs) issue(member, `${name} = ${mine}`, `${name} = ${theirs}`, evidence("static-resolved"));
      }
      continue;
    }
    if (sdk) {
      observation.judged.push(block.id);
      for (const [name, value] of Object.entries(sdk.named)) {
        const key = foldKey(name);
        if (!allowed.has(key)) {
          issue(member, `argument ${name}`, `no ${name} in the request`, evidence("static-resolved"));
          continue;
        }
        const mine = literalOf(value);
        const theirs = literalOf(allowed.get(key));
        if (mine !== undefined && theirs !== undefined && mine !== theirs) issue(member, `${name} = ${mine}`, `${name} = ${theirs}`, evidence("static-resolved"));
      }
      continue;
    }
    if (block.language === undefined && block.lowered.some((item) => item.kind === "none" && item.reason === "language-out-of-scope")) {
      observation.judged.push(block.id);
      for (const name of lexicalKeys(block.code)) {
        const key = foldKey(name);
        if (allowed.has(key) || headerNames.has(key) || HEADERISH.test(name)) continue;
        issue(member, `key ${name}`, `no ${name} in the request`, evidence("static-lexical"), true);
      }
      continue;
    }
    observation.notJudged.push({ block: block.id, reason: "not-lowered" });
  }
}
