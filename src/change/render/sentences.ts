/**
 * The one sentence writer (design-pr8 decision 5, 2.7). A cause is said in the diff engine's own words
 * (WireChange.text), which name the side of the wire by construction; there is no sentence per category.
 * Every renderer (terminal, comment, annotations, SARIF, changelog, migration) says a cause through
 * causeSentence and a package through decisionLine, so the same fact reads the same everywhere.
 *
 * Renderers read a ChangeSet and nothing else. Files under src/change/render import change/wire,
 * change/surface and change/witness only as types (a lint test holds this).
 */
import type { OperationKey } from "../../match/key.js";
import { TYPED_CALLER_NOTE, type ChangeKind, type ChangeSet, type PackageRef, type SemverDecision, type SurfaceChange, type SurfaceTarget, type WireCause, type WireChange } from "../model.js";

/** What one probe said about one cause. The shape ObserveResult (change/observe.ts) must satisfy. */
export interface ObservedCause {
  cause: string;
  operation: OperationKey;
  outcome: "failed" | "passed" | "not-probed";
  /** "base-url": a real server the user named. "stand-in": Lockstep's reference server. Never called "observed" without a base URL. */
  against: "base-url" | "stand-in";
  detail: string;
}

export interface RenderContext {
  set: ChangeSet;
  /** The spec file as the user named it; annotations and the comment marker use it. */
  specPath?: string;
  observe?: readonly ObservedCause[];
  /** false drops the per-package detail. */
  detail: boolean;
}

const TARGET_LABEL: Readonly<Record<SurfaceTarget, string>> = {
  ts: "TypeScript SDK",
  python: "Python SDK",
  go: "Go SDK",
  cli: "CLI",
  mcp: "MCP server",
};

const TARGET_ORDER: readonly SurfaceTarget[] = ["ts", "python", "go", "cli", "mcp"];

export function targetLabel(target: SurfaceTarget): string {
  return TARGET_LABEL[target];
}

/** "TypeScript SDK (@acme/sdk)". */
export function packageLabel(pkg: PackageRef): string {
  return `${TARGET_LABEL[pkg.target]} (${pkg.name})`;
}

function capitalize(text: string): string {
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}` : text;
}

function listed(items: readonly string[], limit: number): string {
  if (items.length <= limit) return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : (items[0] ?? "");
  return `${items.slice(0, limit).join(", ")} and ${items.length - limit} more`;
}

/**
 * One sentence for one cause, from its rows' engine text. One row: "GET /v1/widgets: added the new required
 * `query` request parameter `region`." Several rows (one per operation the cause reaches): the first row's
 * text, then the operations. A row with no operation (a document-level rule) is its text alone.
 */
export function causeSentence(cause: WireCause, rows: readonly WireChange[]): string {
  const own = cause.rows.map((index) => rows[index]).filter((row): row is WireChange => row !== undefined);
  const first = own[0];
  const text = (first?.text ?? cause.rule).trim().replace(/\.$/, "");
  const operations = [...new Set(own.map((row) => row.operationKey).filter((key): key is OperationKey => key !== undefined))];
  if (!operations.length) return `${capitalize(text)}.`;
  if (operations.length === 1) return `${operations[0]}: ${text}.`;
  return `${capitalize(text)}, in ${operations.length} operations: ${listed(operations, 4)}.`;
}

const CHANGE_WORDS: Readonly<Record<ChangeKind, string>> = {
  removed: "was removed",
  added: "was added",
  renamed: "was renamed",
  "now-required": "is now required",
  "now-optional": "is now optional",
  "type-narrowed": "accepts fewer values",
  "type-widened": "accepts more values",
  "type-changed": "changed type",
  "kind-changed": "changed kind",
  "position-changed": "moved position",
  "member-removed": "lost a member",
  "member-added": "gained a member",
  deprecated: "is deprecated",
  "origin-changed": "now maps to a different API element",
};

function targetOfKey(key: string): SurfaceTarget | undefined {
  const target = key.slice(0, key.indexOf(":"));
  return target in TARGET_LABEL ? (target as SurfaceTarget) : undefined;
}

/** One sentence for one surface change: its own sentence when the surface stage wrote one, else built from its fields. */
export function surfaceSentence(change: SurfaceChange): string {
  if (change.sentence.trim()) return change.sentence.trim();
  const target = targetOfKey(change.package);
  const name = change.before?.name ?? change.after?.name ?? change.symbol;
  const renamed = change.change === "renamed" && change.after ? ` to ${change.after.name}` : "";
  return `${target ? `${TARGET_LABEL[target]}: ` : ""}${name} ${CHANGE_WORDS[change.change]}${renamed}.`;
}

function proof(decision: SemverDecision): string {
  if (decision.unproven) return `unproven: ${decision.unproven}`;
  const sources = [...new Set(decision.reasons.map((reason) => reason.source))];
  if (!sources.length) return "nothing changed";
  return sources
    .map((source) => {
      const count = decision.reasons.filter((reason) => reason.source === source).length;
      return source === "surface" ? `${count} surface change${count === 1 ? "" : "s"}` : source === "generated-text" ? "generated text only" : source;
    })
    .join(", ");
}

/**
 * One line per package: "Go SDK (github.com/acme/acme-go) major 1.4.2 -> 2.0.0 (3 surface changes)". Below
 * 1.0 the required level and the digit that moves differ, so both are named.
 */
export function decisionLine(decision: SemverDecision): string {
  return `${packageLabel(decision.package)} ${releasePhrase(decision)}`;
}

/** decisionLine without the package label: "major 1.4.2 -> 2.0.0 (3 surface changes)". */
export function releasePhrase(decision: SemverDecision): string {
  if (decision.required === "none") return `no release, stays ${decision.from}`;
  const level = decision.level === decision.required ? decision.level : `${decision.required} (below 1.0 a ${decision.level})`;
  const gate = decision.gate === "fail"
    ? decision.goModulePath
      ? `; fails: the module path must be ${decision.goModulePath.required}`
      : "; fails: a public symbol changed with no wire change behind it"
    : decision.gate === "needs-approval"
      ? "; needs approval"
      : "";
  return `${level} ${decision.from} -> ${decision.to} (${proof(decision)}${gate})`;
}

/** Cause ids in the order renderers list them: unapproved breaking first, then by severity, then by id. */
export function orderedCauses(set: ChangeSet): WireCause[] {
  const rank = (cause: WireCause): number => (cause.severity === "high" || cause.severity === "critical" ? (cause.approval ? 1 : 0) : cause.severity === "medium" ? 2 : 3);
  return [...set.causes].sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The packages a cause reaches: those whose surface change or silent list names it, or whose decision cites it. */
export function packagesOf(set: ChangeSet, causeId: string): PackageRef[] {
  const out: PackageRef[] = [];
  for (const decision of Object.values(set.decisions) as SemverDecision[]) {
    const key = decision.package.key;
    const surface = (set.surface[key] ?? []) as readonly SurfaceChange[];
    const named = surface.some((change) => change.causes.includes(causeId))
      || (set.silentWire[key] ?? []).includes(causeId)
      || decision.reasons.some((reason) => reason.refs.includes(causeId));
    if (named) out.push(decision.package);
  }
  return out.sort((a, b) => TARGET_ORDER.indexOf(a.target) - TARGET_ORDER.indexOf(b.target) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The text with Markdown code marks removed, for terminals and annotations. */
export function plain(text: string): string {
  return text.replace(/`/g, "");
}

export function isBreakingCause(cause: WireCause): boolean {
  return cause.severity === "high" || cause.severity === "critical";
}

/** The first located row of a cause: where an annotation points. */
/**
 * The line of the head spec file to point at for a row location. A base-side row (a removal) carries a
 * base-file line, which would land on an unrelated head line, so it points at `headLine`: the nearest node
 * the head file still holds.
 */
export function headFileLine(at: WireChange["at"] | undefined): number | undefined {
  return at?.side === "base" ? at.headLine : at?.line;
}

export function causeAt(cause: WireCause, rows: readonly WireChange[]): WireChange["at"] | undefined {
  for (const index of cause.rows) {
    const at = rows[index]?.at;
    if (at) return at;
  }
  return undefined;
}

/** "Customer.phone": the owner type's last word and the property path of a cause, when it has an owner. */
export function causeSubject(cause: WireCause): string | undefined {
  if (!cause.owner) return undefined;
  const type = cause.owner.type.split("/").pop()!.replace(/^(?:[a-z]:)+/, "").replace(/^p\./, "");
  return [type, ...cause.owner.path].join(".");
}

/**
 * The fields a package's typed callers read or send that a wire rule alone made breaking (the interim level
 * while the surface ledger is not built), named as "Customer.phone". Empty when no reason is of that kind.
 */
export function typedCallerSubjects(decision: SemverDecision, causes: readonly WireCause[]): string[] {
  const byId = new Map(causes.map((cause) => [cause.id, cause]));
  const names = new Set<string>();
  for (const reason of decision.reasons) {
    if (reason.source !== "wire" || !reason.note.includes(TYPED_CALLER_NOTE)) continue;
    for (const ref of reason.refs) {
      const cause = byId.get(ref);
      const subject = cause ? causeSubject(cause) : undefined;
      if (subject) names.add(subject);
    }
  }
  return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
