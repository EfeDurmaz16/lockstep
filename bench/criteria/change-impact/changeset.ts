// Readers of what diff --json, pr-check --json and bump --json print, in both shapes a build may give:
// the legacy documents (changes, report.changes, impact.surfaces, sdks) and the ChangeSet of
// design-pr8.md 2.5 (format "lockstep.changeset/1": wire, causes, surface, decisions, verdict, findings).
// The criteria that read these outputs (change-impact CH-01 to CH-08, CH-11, CH-12, from version 2) call
// these readers and never branch on which build printed the document: a shape is recognized by its
// fields. Nothing here names an operation or a generator.

export type Lang = "typescript" | "python" | "go" | "cli" | "mcp";
export type LevelName = "major" | "minor" | "patch" | "none";

export interface WireRow {
  rule?: string;
  level?: string;
  direction?: string;
  text?: string;
  operationKey?: string;
  operationId?: { before?: string; after?: string };
}
export interface SymbolDoc {
  id?: string;
  name?: string;
  kind?: string;
}
export interface SurfaceChangeDoc {
  package?: string;
  symbol?: string;
  symbolKind?: string;
  change?: string;
  rule?: string;
  requires?: string;
  compat?: string;
  before?: SymbolDoc;
  after?: SymbolDoc;
  operation?: string;
  causes?: string[];
  sentence?: string;
}
export interface DecisionDoc {
  package?: { key?: string; target?: string; name?: string; version?: string };
  required?: string;
  level?: string;
}
export interface ChangeDoc {
  format?: string;
  /** Legacy diff --json. */
  changes?: unknown[];
  wire?: WireRow[];
  causes?: unknown[];
  surface?: Record<string, SurfaceChangeDoc[]>;
  decisions?: Record<string, DecisionDoc>;
  verdict?: { conclusion?: string; title?: string; noChange?: boolean; reducedCoverage?: boolean };
  findings?: unknown[];
  api?: { breaking?: unknown[] };
  /** diff --observe: the observed side (design bend of stage L0: the ChangeSet carries it when --observe ran). */
  observe?: { observedFailures?: number; predictedBreaking?: number };
  /** Legacy pr-check --json. */
  report?: { changes?: Array<{ id?: string; kind?: string; category?: string; operationId?: string; path?: string }> };
  impact?: { surfaces?: Array<{ surface: string; methods?: Array<{ name?: string; status?: string; breaking?: boolean; flags?: string[] }> }> };
  comment?: string;
  annotations?: Array<{ title?: string; message?: string }>;
  /** Legacy bump --json. */
  sdks?: Array<{ surface?: string; level?: string }>;
  changelog?: string;
  /** Legacy diff --observe. */
  observedFailures?: number;
  breaking?: number;
}

export function asChangeDoc(json: unknown): ChangeDoc | undefined {
  return json && typeof json === "object" && !Array.isArray(json) ? (json as ChangeDoc) : undefined;
}

/** The document is a ChangeSet (by its format, or by the fields only a ChangeSet has). */
export function isChangeSet(doc: ChangeDoc | undefined): boolean {
  if (!doc) return false;
  if (typeof doc.format === "string" && doc.format.startsWith("lockstep.changeset/")) return true;
  return Array.isArray(doc.wire) && typeof doc.surface === "object" && doc.surface !== null;
}

/** "ts:@acme/sdk" to "typescript"; a legacy surface name passes through. */
export function langOf(target: string | undefined): Lang | undefined {
  if (!target) return undefined;
  const head = target.includes(":") ? target.slice(0, target.indexOf(":")) : target;
  if (head === "ts" || head === "typescript" || head === "node") return "typescript";
  if (head === "python" || head === "py") return "python";
  if (head === "go") return "go";
  if (head === "cli") return "cli";
  if (head === "mcp") return "mcp";
  return undefined;
}

/** Every surface change of a ChangeSet with the language of its package. */
export function surfaceChanges(doc: ChangeDoc | undefined): Array<SurfaceChangeDoc & { lang?: Lang }> {
  const out: Array<SurfaceChangeDoc & { lang?: Lang }> = [];
  for (const [key, rows] of Object.entries(doc?.surface ?? {})) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const lang = langOf(row.package ?? key);
      out.push(lang ? { ...row, lang } : { ...row });
    }
  }
  return out;
}

/** How many changes the document reports: legacy changes, or wire rows plus surface changes (findings when both are empty). */
export function changeCount(doc: ChangeDoc | undefined): number {
  if (!doc) return 0;
  if (!isChangeSet(doc)) return Array.isArray(doc.changes) ? doc.changes.length : Array.isArray(doc.report?.changes) ? doc.report!.changes!.length : 0;
  const count = (doc.wire?.length ?? 0) + surfaceChanges(doc).length;
  return count > 0 ? count : Array.isArray(doc.findings) ? doc.findings.length : 0;
}

/** An oasdiff rule id as a ChangeSet carries it: the native differ's twin `lockstep/<family>.<id>` reads as `<id>`. */
export function bareRule(rule: string): string {
  return rule.replace(/^lockstep\/[^.]*\./, "");
}

/** The wire rules a document reports: a ChangeSet's wire rows, or a legacy document's change kinds. */
export function reportedRules(doc: ChangeDoc | undefined): Set<string> {
  const out = new Set<string>();
  if (!doc) return out;
  if (isChangeSet(doc)) {
    for (const row of doc.wire ?? []) if (row.rule) out.add(bareRule(row.rule));
    return out;
  }
  for (const row of [...(Array.isArray(doc.changes) ? doc.changes : []), ...(doc.report?.changes ?? [])] as Array<{ kind?: string; category?: string }>) {
    if (row.kind) out.add(row.kind);
    if (row.category) out.add(row.category);
  }
  return out;
}

/** The rules of a ChangeSet's causes at severity high or critical (empty for a legacy document). */
export function highCauseRules(doc: ChangeDoc | undefined): Set<string> {
  const out = new Set<string>();
  if (!isChangeSet(doc)) return out;
  for (const cause of (doc!.causes ?? []) as Array<{ rule?: string; severity?: string }>) {
    if (cause.rule && (cause.severity === "high" || cause.severity === "critical")) out.add(bareRule(cause.rule));
  }
  return out;
}

/**
 * The run says "No API change": the words anywhere in what it printed, the ChangeSet's own verdict.noChange,
 * or (legacy only) a success that reports zero changes. A ChangeSet success with changes is not "no change".
 */
export function saysNoChange(doc: ChangeDoc | undefined, text: string): boolean {
  if (/no api change/i.test(text) || /no api change/i.test(doc?.verdict?.title ?? "") || /no api change/i.test(doc?.comment ?? "")) return true;
  if (isChangeSet(doc)) return doc!.verdict?.noChange === true;
  return doc?.verdict?.conclusion === "success" && (doc.report?.changes?.length ?? 0) === 0;
}

const ORDER: Record<string, number> = { none: 0, patch: 1, minor: 2, major: 3 };

/**
 * The level each language needs: legacy sdks[].level, or the ChangeSet decision's required level (before
 * the pre-1.0 shift, which is what compile truth is about). Several packages of one language: the highest.
 */
export function levelsByLanguage(doc: ChangeDoc | undefined): Partial<Record<Lang, string>> {
  const out: Partial<Record<Lang, string>> = {};
  const take = (lang: Lang | undefined, level: string | undefined): void => {
    if (!lang || !level) return;
    if (out[lang] === undefined || (ORDER[level] ?? -1) > (ORDER[out[lang]!] ?? -1)) out[lang] = level;
  };
  if (isChangeSet(doc)) {
    for (const [key, decision] of Object.entries(doc!.decisions ?? {})) take(langOf(decision.package?.target ?? decision.package?.key ?? key), decision.required ?? decision.level);
    return out;
  }
  for (const sdk of doc?.sdks ?? []) take(langOf(sdk.surface), sdk.level);
  return out;
}

/** "ts:client.widgets.list(region)" to "client.widgets.list": the method a symbol id belongs to. */
export function methodOfSymbol(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const bare = id.replace(/^[a-z]+:/, "");
  const cut = bare.indexOf("(");
  return (cut >= 0 ? bare.slice(0, cut) : bare).trim() || undefined;
}

export interface PrintedName {
  surface: Lang;
  name: string;
  /** A CLI flag a printed method row names. */
  flags: string[];
}

/**
 * The method, command and tool names a run prints, per surface, with the flags it names: legacy
 * impact.surfaces, or the ChangeSet's surface changes (a flag change counts as its command's flag).
 */
export function printedNames(doc: ChangeDoc | undefined): PrintedName[] {
  const out: PrintedName[] = [];
  if (!isChangeSet(doc)) {
    for (const surface of doc?.impact?.surfaces ?? []) {
      const lang = langOf(surface.surface);
      if (!lang) continue;
      for (const method of surface.methods ?? []) if (method.name) out.push({ surface: lang, name: method.name, flags: method.flags ?? [] });
    }
    return out;
  }
  for (const change of surfaceChanges(doc)) {
    if (!change.lang) continue;
    const symbol = change.before ?? change.after;
    const name = symbol?.name;
    const kind = change.symbolKind ?? symbol?.kind;
    if (!name) continue;
    if (kind === "flag") {
      const command = methodOfSymbol(change.symbol)?.replace(/\s+--\S+$/, "") ?? "";
      out.push({ surface: change.lang, name: command, flags: [name] });
    } else if (kind === "method" || kind === "accessor" || kind === "command" || kind === "tool") out.push({ surface: change.lang, name, flags: [] });
  }
  return out.filter((row) => row.name || row.flags.length);
}

/** Methods of a surface a run marks breaking: legacy methods[].breaking, or ChangeSet changes that are breaking or need a major. */
export function breakingMethods(doc: ChangeDoc | undefined, lang: Lang): { names: string[]; unresolved: number } {
  if (!isChangeSet(doc)) {
    const names = (doc?.impact?.surfaces?.find((surface) => langOf(surface.surface) === lang)?.methods ?? []).filter((method) => method.breaking).map((method) => method.name ?? "");
    return { names, unresolved: 0 };
  }
  const names = new Set<string>();
  let unresolved = 0;
  for (const change of surfaceChanges(doc)) {
    if (change.lang !== lang) continue;
    if (change.compat !== "breaking" && change.requires !== "major") continue;
    const kind = change.symbolKind;
    if (kind === "method" || kind === "param" || kind === "accessor") {
      const name = kind === "method" ? (change.before?.name ?? change.after?.name ?? methodOfSymbol(change.symbol)) : methodOfSymbol(change.symbol);
      if (name) names.add(name);
      else unresolved += 1;
    } else unresolved += 1;
  }
  return { names: [...names], unresolved };
}

/** Every explanation sentence a run prints: legacy annotations and changelog lines, ChangeSet wire texts and surface sentences. */
export function sentencesOf(...docs: Array<ChangeDoc | undefined>): string[] {
  const out: string[] = [];
  for (const doc of docs) {
    if (!doc) continue;
    for (const row of doc.annotations ?? []) if (row.message) out.push(row.message);
    for (const line of (doc.changelog ?? "").split("\n")) if (/^- /.test(line)) out.push(line.slice(2));
    if (isChangeSet(doc)) {
      for (const row of doc.wire ?? []) if (row.text) out.push(row.text);
      for (const change of surfaceChanges(doc)) if (change.sentence) out.push(change.sentence);
    }
  }
  return [...new Set(out)];
}

/** An operationId change is reported as a rename: a legacy rename row, a wire rule about the operation id, or a renamed surface change. */
export function reportsRename(doc: ChangeDoc | undefined): boolean {
  if (!isChangeSet(doc)) return (doc?.report?.changes ?? []).some((row) => /rename|operation-?id/i.test(`${row.kind} ${row.category}`));
  return (doc!.wire ?? []).some((row) => /operation-?id/i.test(row.rule ?? "") || (row.operationId?.before !== undefined && row.operationId.after !== undefined && row.operationId.before !== row.operationId.after)) || surfaceChanges(doc).some((change) => change.change === "renamed");
}

/** The renamed operation is shown as added: a legacy added method or added-operation row, or (ChangeSet) an added endpoint or an added method with no rename beside it. */
export function showsAddedOperation(doc: ChangeDoc | undefined): boolean {
  if (!isChangeSet(doc)) return (doc?.impact?.surfaces ?? []).some((surface) => (surface.methods ?? []).some((method) => method.status === "added")) || (doc?.report?.changes ?? []).some((row) => /added-operation/.test(String(row.category)));
  if ((doc!.wire ?? []).some((row) => /^endpoint-added$|added-operation/.test(row.rule ?? ""))) return true;
  const changes = surfaceChanges(doc);
  return changes.some((change) => change.change === "added" && change.symbolKind === "method") && !changes.some((change) => change.change === "renamed");
}

/** diff --observe counts: legacy top-level fields, or the ChangeSet's observe block and api.breaking. */
export function observeCounts(doc: ChangeDoc | undefined): { observed?: number; breaking?: number } {
  if (!doc) return {};
  if (isChangeSet(doc)) {
    const out: { observed?: number; breaking?: number } = {};
    if (typeof doc.observe?.observedFailures === "number") out.observed = doc.observe.observedFailures;
    const breaking = typeof doc.observe?.predictedBreaking === "number" ? doc.observe.predictedBreaking : Array.isArray(doc.api?.breaking) ? doc.api!.breaking!.length : undefined;
    if (breaking !== undefined) out.breaking = breaking;
    return out;
  }
  const out: { observed?: number; breaking?: number } = {};
  if (typeof doc.observedFailures === "number") out.observed = doc.observedFailures;
  if (typeof doc.breaking === "number") out.breaking = doc.breaking;
  return out;
}

/** Go names in one form: "(*WidgetsService).List", "client.Widgets.List", "WidgetsService.List" all to "widgets.list". */
export function goKey(name: string): string {
  const cleaned = name.replace(/[()*]/g, "").replace(/^client\./i, "");
  const parts = cleaned.split(".").filter(Boolean);
  const tail = parts.slice(-2).map((part, index) => (index === 0 && parts.length > 1 ? part.replace(/Service$/, "") : part));
  return tail.join(".").toLowerCase();
}

/** A printed dotted name matches a known one when one ends with the other on whole segments (client prefixes differ by language). */
export function dottedMatch(printed: string, known: Iterable<string>): boolean {
  const bare = printed.replace(/^(client|sdk)\./, "").trim();
  for (const name of known) {
    const other = name.replace(/^(client|sdk)\./, "").trim();
    if (!other) continue;
    if (bare === other || bare.endsWith(`.${other}`) || other.endsWith(`.${bare}`)) return true;
  }
  return false;
}
