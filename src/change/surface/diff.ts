/**
 * The generic surface diff (design-pr8 2.4, 3.6): two snapshots of one package in, rule-checked SurfaceChanges
 * out. Language neutral; what a change costs is the rule catalog's call (rules/*.ts).
 *
 *   pair by id; a child of a renamed parent is paired under the parent's old id
 *   only in base -> removed; only in head -> added (not repeated for the children of a removed or added parent)
 *   a removed and an added symbol of the same kind with the same non-empty origin -> one renamed
 *   both: operation or type origin differs -> origin-changed (a renamed path hole is not a move)
 *         required false -> true: now-required; true -> false: now-optional
 *         symbol or param kind differs: kind-changed; position differs for positional params: position-changed
 *         literal or union members: member-removed | member-added, one change per member
 *         relate(type): widened | narrowed | changed -> type-widened | type-narrowed | type-changed
 *         deprecated false -> true: deprecated
 *   no rule -> "<target>.unclassified": major, confirmed by a witness, else patch
 *   requires = override ?? (pragmatic mode and rule.pragmatic ? rule.pragmatic : rule.requires)
 *
 * Causes are left empty: join.ts ties a change to the wire causes that reach its origin.
 */
import { fingerprint } from "../../findings/index.js";
import type { Blame } from "../../findings/types.js";
import { parseOperationKey } from "../../match/key.js";
import { pathParams, pathShape } from "../../match/route.js";
import type {
  ChangeKind,
  Level,
  ReleasePolicy,
  SurfaceChange,
  SurfaceSnapshot,
  SurfaceSymbol,
  SurfaceTarget,
  SymbolOrigin,
  TypeRef,
  WitnessFailure,
  WitnessRun,
} from "../model.js";
import { ruleById, ruleFor, ruleTarget, unclassifiedRule, type SurfaceRule } from "./rules/index.js";
import { compareText } from "./snapshot.js";
import { relate, typeLabel, typeText, type TypeResolver } from "./typeref.js";

export interface DiffOptions {
  mode: "compile" | "pragmatic";
  overrides: ReleasePolicy["rules"];
}

export interface ApidiffReport {
  incompatible: Array<{ object: string; message: string }>;
  compatible: Array<{ object: string; message: string }>;
}

/** The finding code every surface change carries; the rule id is its kind. */
export const SURFACE_FINDING_CODE = "LS-CHANGE-SURFACE" as const;

const TARGET_LABEL: Readonly<Record<SurfaceTarget, string>> = { ts: "TypeScript", python: "Python", go: "Go", cli: "CLI", mcp: "MCP" };
const BLAME: Readonly<Record<SurfaceTarget, Blame>> = { ts: "sdk", python: "sdk", go: "sdk", cli: "cli", mcp: "mcp" };

/** Wrappers that are peeled together before members are compared: "array of enum" against "array of enum". */
const PEEL = new Set<TypeRef["t"]>(["array", "map", "optional", "nullable", "pointer"]);

interface Found {
  change: ChangeKind;
  member?: string;
}

export function diffSurface(before: SurfaceSnapshot, after: SurfaceSnapshot, options: DiffOptions): SurfaceChange[] {
  if (before.package.target !== after.package.target) {
    throw new Error(`surface diff: ${before.package.key} and ${after.package.key} are not the same target`);
  }
  const target = after.package.target;
  const base = new Map(before.symbols.map((symbol) => [symbol.id, symbol]));
  const head = new Map(after.symbols.map((symbol) => [symbol.id, symbol]));
  const resolve: TypeResolver = (ref, side) => (side === "before" ? base : head).get(ref);
  const evidence = before.basis === "model" || after.basis === "model" ? "model" : "rule-only";
  const out: Array<SurfaceChange & { order: string }> = [];

  const emit = (found: Found, b: SurfaceSymbol | undefined, h: SurfaceSymbol | undefined): void => {
    const change = surfaceChange(target, after, found, b, h, options, evidence, base, head);
    out.push({ ...change, order: found.member ?? "" });
  };

  // Pair by id, level by level, so a child of a renamed parent is compared under the parent's old id.
  const headToBase = new Map<string, string>();
  const pairedBase = new Set<string>();
  const renamed: Array<[SurfaceSymbol, SurfaceSymbol]> = [];
  const baseDepth = depths(base);
  const headDepth = depths(head);
  const maxDepth = Math.max(0, ...baseDepth.values(), ...headDepth.values());
  for (let depth = 0; depth <= maxDepth; depth++) {
    const heads = after.symbols.filter((symbol) => headDepth.get(symbol.id) === depth);
    const unmatchedHeads: SurfaceSymbol[] = [];
    for (const symbol of heads) {
      const parentBase = symbol.parent !== undefined ? headToBase.get(symbol.parent) : undefined;
      const translated = symbol.parent !== undefined && parentBase !== undefined && symbol.id.startsWith(symbol.parent)
        ? parentBase + symbol.id.slice(symbol.parent.length)
        : symbol.id;
      if (base.has(translated) && !pairedBase.has(translated)) {
        headToBase.set(symbol.id, translated);
        pairedBase.add(translated);
      } else {
        unmatchedHeads.push(symbol);
      }
    }
    const unmatchedBases = before.symbols.filter((symbol) => baseDepth.get(symbol.id) === depth && !pairedBase.has(symbol.id));
    // A rename needs exactly one removed and one added symbol of the same kind on the same origin.
    const bucket = (symbol: SurfaceSymbol): string | undefined =>
      symbol.origin.length === 0 ? undefined : `${symbol.kind}\u0000${originKey(symbol.origin, true)}`;
    const removedBy = groupBy(unmatchedBases, bucket);
    const addedBy = groupBy(unmatchedHeads, bucket);
    for (const [key, removed] of removedBy) {
      const added = addedBy.get(key);
      if (removed.length !== 1 || added?.length !== 1) continue;
      headToBase.set(added[0]!.id, removed[0]!.id);
      pairedBase.add(removed[0]!.id);
      renamed.push([removed[0]!, added[0]!]);
    }
  }
  const renamedHeads = new Set(renamed.map(([, h]) => h.id));

  for (const [b, h] of renamed) {
    emit({ change: "renamed" }, b, h);
    for (const found of compare(b, h, resolve)) emit(found, b, h);
  }
  for (const h of after.symbols) {
    const baseId = headToBase.get(h.id);
    if (baseId === undefined || renamedHeads.has(h.id)) continue;
    const b = base.get(baseId)!;
    for (const found of compare(b, h, resolve)) emit(found, b, h);
  }
  const removedIds = new Set(before.symbols.filter((symbol) => !pairedBase.has(symbol.id)).map((symbol) => symbol.id));
  for (const id of removedIds) {
    const b = base.get(id)!;
    if (b.parent !== undefined && removedIds.has(b.parent)) continue;
    emit({ change: "removed" }, b, undefined);
  }
  const addedIds = new Set(after.symbols.filter((symbol) => !headToBase.has(symbol.id)).map((symbol) => symbol.id));
  for (const id of addedIds) {
    const h = head.get(id)!;
    if (h.parent !== undefined && addedIds.has(h.parent)) continue;
    emit({ change: "added" }, undefined, h);
  }
  return sortChanges(out).map(({ order: _order, ...change }) => change);
}

/** Go only: turns the vendored apidiff report into changes. The Go lane is deferred until PR 6 lands. */
export function changesFromApidiff(
  _report: ApidiffReport,
  _before: SurfaceSnapshot,
  _after: SurfaceSnapshot,
  _options: DiffOptions,
): SurfaceChange[] {
  throw new Error("go lane not built: changesFromApidiff lands with the Go language lane (design-pr8 4.5), after PR 6");
}

/**
 * Applies witness results to the changes of the run's package (design-pr8 2.4, 3.7). A failing line accounts for
 * the changes whose symbol it names; a line that names none of them accounts for the changes on the symbols it
 * names as parents (a new required param fails the call line of its method).
 *   confirm "required":    failed -> witness-confirmed; not failed -> witness-refuted at the rule's `unconfirmed`.
 *   confirm "consistency": the witness wins: a breaking rule that did not fail drops to `unconfirmed`; a
 *                          non-breaking rule whose line failed becomes a confirmed major.
 *   witness did not run:   the rule level stands, evidence witness-unavailable.
 * A failing line no change accounts for adds one "<target>.witness.unexplained" change (major, breaking).
 * Lines in run.invalid failed against the base kit and are ignored.
 */
export function confirm(changes: readonly SurfaceChange[], run: WitnessRun, before: SurfaceSnapshot): SurfaceChange[] {
  const mine = (change: SurfaceChange): boolean => change.package === run.package;
  if (!run.ran) {
    return changes.map((change) => {
      if (!mine(change) || ruleById(change.rule)?.confirm === "none" || confirmOf(change) === "none") return change;
      return { ...change, evidence: "witness-unavailable" };
    });
  }
  const invalid = new Set(run.invalid);
  const failures = run.failures.filter((failure) => !invalid.has(failure.id));
  const accounted = new Map<number, WitnessFailure[]>();
  const unexplained: WitnessFailure[] = [];
  for (const failure of failures) {
    const names = new Set(failure.symbols);
    const ids = (change: SurfaceChange): string[] => [change.symbol, change.before?.id, change.after?.id].filter((id): id is string => id !== undefined);
    const parents = (change: SurfaceChange): string[] => [change.before?.parent, change.after?.parent].filter((id): id is string => id !== undefined);
    let hits = changes.flatMap((change, i) => (mine(change) && ids(change).some((id) => names.has(id)) ? [i] : []));
    if (hits.length === 0) hits = changes.flatMap((change, i) => (mine(change) && parents(change).some((id) => names.has(id)) ? [i] : []));
    if (hits.length === 0) unexplained.push(failure);
    for (const i of hits) accounted.set(i, [...(accounted.get(i) ?? []), failure]);
  }

  const out = changes.map((change, i): SurfaceChange => {
    if (!mine(change)) return change;
    const mode = confirmOf(change);
    if (mode === "none") return change;
    const rule = ruleById(change.rule) ?? unclassifiedRule(change.package.split(":")[0] as SurfaceTarget);
    const failed = accounted.get(i);
    const witness = failed?.map(({ symbols: _symbols, ...line }) => line);
    if (failed) {
      if (mode === "consistency" && change.compat !== "breaking") {
        return { ...change, evidence: "witness-confirmed", witness, requires: "major", compat: "breaking" };
      }
      return { ...change, evidence: "witness-confirmed", witness };
    }
    if (mode === "consistency" && change.compat !== "breaking") return { ...change, evidence: "witness-confirmed" };
    return { ...change, evidence: "witness-refuted", requires: rule.unconfirmed ?? "minor" };
  });

  const target = run.target;
  const byId = new Map(before.symbols.map((symbol) => [symbol.id, symbol]));
  for (const failure of unexplained) {
    const symbol = failure.symbols.map((id) => byId.get(id)).find((found) => found !== undefined);
    const id = symbol?.id ?? failure.symbols[0] ?? `witness:${failure.id}`;
    const rule = `${ruleTarget(target)}.witness.unexplained`;
    const sentence = `${TARGET_LABEL[target]}: a caller line that compiled against the old package fails on the new one: ${failure.code.trim()} (${failure.message})`;
    out.push({
      package: run.package,
      symbol: id,
      symbolKind: symbol?.kind ?? "method",
      change: "type-changed",
      variance: symbol?.variance ?? "in",
      rule,
      requires: "major",
      compat: "breaking",
      evidence: "witness-confirmed",
      ...(symbol ? { before: symbol } : {}),
      ...(operationOf(symbol) ? { operation: operationOf(symbol)! } : {}),
      causes: [],
      witness: [{ id: failure.id, line: failure.line, message: failure.message, code: failure.code }],
      sentence,
      finding: fingerprint({
        code: SURFACE_FINDING_CODE,
        kind: rule,
        blame: BLAME[target],
        subject: run.package,
        operationKey: operationOf(symbol),
        anchors: [id, failure.code.trim()],
      }),
    });
  }
  return sortChanges(out.map((change) => ({ ...change, order: "" }))).map(({ order: _order, ...change }) => change);
}

/* ------------------------------------------------------------------------ */

/** The confirm mode a change was made under. A change whose rule is not in any catalog is an unclassified one. */
function confirmOf(change: SurfaceChange): SurfaceRule["confirm"] {
  const rule = ruleById(change.rule);
  if (rule) return rule.confirm;
  return change.rule.endsWith(".unclassified") ? "required" : "none";
}

function compare(b: SurfaceSymbol, h: SurfaceSymbol, resolve: TypeResolver): Found[] {
  const found: Found[] = [];
  if (originKey(b.origin, false) !== originKey(h.origin, false) && b.origin.length > 0 && h.origin.length > 0) found.push({ change: "origin-changed" });
  if (b.kind !== h.kind || (b.param && h.param && b.param.kind !== h.param.kind)) found.push({ change: "kind-changed" });
  if (b.param && h.param) {
    if (!b.param.required && h.param.required) found.push({ change: "now-required" });
    if (b.param.required && !h.param.required) found.push({ change: "now-optional" });
    if (b.param.kind === "positional" && h.param.kind === "positional" && b.param.position !== h.param.position) found.push({ change: "position-changed" });
  }
  if (b.type && h.type) found.push(...typeChanges(b.type, h.type, resolve));
  else if (b.type || h.type) found.push({ change: "type-changed" });
  if (!b.deprecated && h.deprecated) found.push({ change: "deprecated" });
  return found;
}

function typeChanges(before: TypeRef, after: TypeRef, resolve: TypeResolver): Found[] {
  let left = before;
  let right = after;
  while (PEEL.has(left.t) && left.t === right.t && "of" in left && "of" in right && !Array.isArray(left.of)) {
    left = left.of as TypeRef;
    right = right.of as TypeRef;
  }
  if (left.t === "literal" && right.t === "literal") {
    const was = new Map(left.values.map((value) => [JSON.stringify(value), String(value)]));
    const now = new Map(right.values.map((value) => [JSON.stringify(value), String(value)]));
    const found: Found[] = [];
    for (const [key, text] of was) if (!now.has(key)) found.push({ change: "member-removed", member: text });
    for (const [key, text] of now) if (!was.has(key)) found.push({ change: "member-added", member: text });
    if (found.length > 0) return found;
  }
  if (left.t === "union" && right.t === "union") {
    const was = new Map(left.of.map((member) => [typeText(member), typeLabel(member)]));
    const now = new Map(right.of.map((member) => [typeText(member), typeLabel(member)]));
    const found: Found[] = [];
    for (const [key, text] of was) if (!now.has(key)) found.push({ change: "member-removed", member: text });
    for (const [key, text] of now) if (!was.has(key)) found.push({ change: "member-added", member: text });
    if (found.length > 0) return found;
  }
  const relation = relate(before, after, resolve);
  if (relation === "same") return [];
  return [{ change: relation === "widened" ? "type-widened" : relation === "narrowed" ? "type-narrowed" : "type-changed" }];
}

function surfaceChange(
  target: SurfaceTarget,
  after: SurfaceSnapshot,
  found: Found,
  b: SurfaceSymbol | undefined,
  h: SurfaceSymbol | undefined,
  options: DiffOptions,
  evidence: "model" | "rule-only",
  base: ReadonlyMap<string, SurfaceSymbol>,
  head: ReadonlyMap<string, SurfaceSymbol>,
): SurfaceChange {
  const subject = (h ?? b)!;
  // A removed symbol and a rename are named by the base id; everything else by the base id when paired.
  const symbol = (b ?? h)!.id;
  const rule = ruleFor(target, {
    symbolKind: subject.kind,
    change: found.change,
    variance: subject.variance,
    ...(subject.param ? { paramKind: subject.param.kind, required: subject.param.required } : {}),
  }) ?? unclassifiedRule(target);
  const requires = levelOf(rule, options);
  const owner = h ? ownerName(h, head) : ownerName(b!, base);
  // A CLI command symbol is named as the kit's manifest names it ("widgets list"); a sentence prints what
  // the user types, so the bin goes first ("acme widgets list").
  const typed = (symbol: SurfaceSymbol | undefined, name: string): string => (target === "cli" && symbol?.kind === "command" ? `${after.package.name} ${name}` : name);
  const ownerSymbol = (h ? (h.parent !== undefined ? head.get(h.parent) : undefined) : b!.parent !== undefined ? base.get(b!.parent) : undefined);
  const values: Record<string, string> = {
    name: typed(subject, subject.name),
    owner: owner !== undefined ? typed(ownerSymbol, owner) : after.package.name,
    old: typed(b ?? subject, b?.name ?? subject.name),
    member: found.member ?? "",
    from: b?.type ? typeLabel(b.type) : "nothing",
    to: h?.type ? typeLabel(h.type) : "nothing",
  };
  const operation = operationOf(h) ?? operationOf(b);
  return {
    package: after.package.key,
    symbol,
    symbolKind: subject.kind,
    change: found.change,
    variance: subject.variance,
    rule: rule.id,
    requires,
    compat: rule.compat,
    evidence,
    ...(b ? { before: b } : {}),
    ...(h ? { after: h } : {}),
    ...(operation ? { operation } : {}),
    causes: [],
    sentence: `${TARGET_LABEL[target]}: ${fill(rule.message, values)}`,
    ...(rule.hint ? { hint: fill(rule.hint, values) } : {}),
    finding: fingerprint({
      code: SURFACE_FINDING_CODE,
      kind: rule.id,
      blame: BLAME[target],
      subject: after.package.key,
      operationKey: operation,
      anchors: [symbol, found.change, ...(found.member !== undefined ? [found.member] : [])],
    }),
  };
}

function levelOf(rule: SurfaceRule, options: DiffOptions): Level {
  const override = options.overrides[rule.id]?.requires;
  if (override) return override;
  return options.mode === "pragmatic" && rule.pragmatic ? rule.pragmatic : rule.requires;
}

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

function ownerName(symbol: SurfaceSymbol, byId: ReadonlyMap<string, SurfaceSymbol>): string | undefined {
  return symbol.parent !== undefined ? byId.get(symbol.parent)?.name : undefined;
}

function operationOf(symbol: SurfaceSymbol | undefined): SurfaceChange["operation"] | undefined {
  return symbol?.origin.find((origin) => origin.operation !== undefined)?.operation;
}

/** An operation key with its path holes anonymized, so renaming {user_id} to {id} is not a move. */
function operationShape(key: string): string {
  const parsed = parseOperationKey(key);
  return parsed ? `${parsed.method} ${pathShape(parsed.path)}` : key;
}

/** A path field by its hole's place in the path ("path:#0"), so renaming {user_id} to {id} keeps the field. */
function fieldShape(field: string, operation: string | undefined): string {
  if (!field.startsWith("path:") || operation === undefined) return field;
  const parsed = parseOperationKey(operation);
  const place = parsed ? pathParams(parsed.path).indexOf(field.slice("path:".length)) : -1;
  return place >= 0 ? `path:#${place}` : field;
}

/** withField: the whole origin (renames pair on it). Without: operation and type only (origin-changed). */
function originKey(origin: readonly SymbolOrigin[], withField: boolean): string {
  return JSON.stringify(
    origin
      .map((entry) => [
        entry.operation !== undefined ? operationShape(entry.operation) : "",
        entry.type ?? "",
        withField ? fieldShape(entry.field ?? "", entry.operation) : "",
        withField ? entry.wire ?? "" : "",
      ])
      .sort((left, right) => compareText(left.join("\u0000"), right.join("\u0000"))),
  );
}

function depths(byId: ReadonlyMap<string, SurfaceSymbol>): Map<string, number> {
  const out = new Map<string, number>();
  const depthOf = (symbol: SurfaceSymbol, seen: Set<string>): number => {
    const known = out.get(symbol.id);
    if (known !== undefined) return known;
    const parent = symbol.parent !== undefined ? byId.get(symbol.parent) : undefined;
    const depth = parent && !seen.has(parent.id) ? depthOf(parent, seen.add(symbol.id)) + 1 : 0;
    out.set(symbol.id, depth);
    return depth;
  };
  for (const symbol of byId.values()) depthOf(symbol, new Set());
  return out;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string | undefined): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === undefined) continue;
    out.set(k, [...(out.get(k) ?? []), item]);
  }
  return out;
}

function sortChanges<T extends SurfaceChange & { order: string }>(changes: T[]): T[] {
  return changes.sort(
    (left, right) =>
      compareText(left.package, right.package) ||
      compareText(left.symbol, right.symbol) ||
      compareText(left.change, right.change) ||
      compareText(left.order, right.order) ||
      compareText(left.rule, right.rule) ||
      compareText(left.finding, right.finding),
  );
}
