// Whether a source is judged, or the typed reason it is not. One rule for every consumer
// (section 4.1 of the design), replacing the public-method ratio and the fleet median: a source
// is judged when its own answer key is read at 0.9 or more, or when at least 0.8 of the sites that
// look like requests were read. A source with nothing read always ends with a reason.
import { languageInfo, type LanguageId, type LanguageInfo } from "../lang.js";
import type { SourceArtifacts, SourceFile } from "./files.js";
import type { AbstainReason, SdkModel, SourceRef } from "./model.js";
import { plural } from "./text.js";

export const GRAPH_SHARE_MIN = 0.8;
export const ANSWER_KEY_HIGH = 0.9;

export interface Judgment {
  judged: boolean;
  basis: string;
  abstain?: AbstainReason;
}

/** Code evidence for the reasons a source with requests may still not be judged. */
export interface JudgeSignals {
  /** A literal endpoint ending in /graphql, a gql`` tag or a "query {" document. */
  graphql: SourceRef[];
  /** Public methods that take a URL or path from their caller and forward it to a request. */
  passThrough: SourceRef[];
  /** method_missing, respond_to_missing?, __getattr__, __call, a Proxy. */
  dynamicDispatch: SourceRef[];
}

export interface JudgeContext {
  files: SourceFile[];
  otherLanguages: Record<string, number>;
  /**
   * Files of a language with a frontend that no producer could read because its grammar is missing
   * (SkippedFile grammar-missing, design 4b.1): they count as files of a language Lockstep cannot read.
   */
  grammarMissing?: readonly string[];
  /** What the folder holds besides readable source (files.ts). */
  artifacts?: SourceArtifacts;
  signals?: JudgeSignals;
  /** The frontend that reads each language in this read (default src/lang.ts); TEMPORARY, for ReadOptions.syntaxFrontends. */
  frontendOf?: (language: LanguageId) => LanguageInfo["frontend"];
}

function frontendIn(context: JudgeContext, language: LanguageId): LanguageInfo["frontend"] {
  return context.frontendOf ? context.frontendOf(language) : languageInfo(language).frontend;
}

function where(refs: readonly SourceRef[]): string {
  return refs
    .slice(0, 3)
    .map((ref) => `${ref.file}:${ref.line}`)
    .join(", ");
}

/**
 * The source's own answer key, read well enough to judge it alone and to stand in for the graph share in an
 * absence proof: a key with rows, read at ANSWER_KEY_HIGH or more. A count-only key never qualifies.
 */
export function keyJudges(model: Pick<SdkModel, "answerKey" | "answerKeyRecall">): boolean {
  return model.answerKey !== undefined && !model.answerKey.countOnly && model.answerKeyRecall !== undefined && model.answerKeyRecall >= ANSWER_KEY_HIGH;
}

/** The sentence a judged source carries: what was read, against what. */
export function judgedBasis(model: Pick<SdkModel, "answerKey" | "answerKeyRecall" | "sites" | "graphShare">): string {
  if (model.answerKey && keyJudges(model)) {
    return `answer key: ${model.answerKey.matched} of ${model.answerKey.operations} rows read (${model.answerKey.kind} ${model.answerKey.source})`;
  }
  const witnessed = model.sites.witnessedUnread ? `, ${plural(model.sites.witnessedUnread, "path literal")} with no request read` : "";
  // A count-only key is a ceiling, said as what it is: distinct routes read against the count it states.
  const counted = model.answerKey?.countOnly ? `; ${plural(model.answerKey.matched + model.answerKey.extra, "distinct route")} read, the ${model.answerKey.kind} ${model.answerKey.source} states ${model.answerKey.operations}` : "";
  return `${model.sites.graph} of ${model.sites.package} sites read${witnessed}${counted}`;
}

function abstain(code: AbstainReason["code"], detail: string, evidence: readonly SourceRef[] = []): Judgment {
  return { judged: false, basis: detail, abstain: { code, detail, evidence: evidence.slice(0, 10) } };
}

/** Rule 2: no file in a language with a frontend. */
function nothingReadable(context: JudgeContext): Judgment {
  const others = Object.entries(context.otherLanguages).filter(([, count]) => count > 0);
  const missing = new Set(context.grammarMissing ?? []);
  const unread = context.files.filter((file) => frontendIn(context, file.language) === "none" || missing.has(file.rel));
  const byLanguage = new Map<string, number>();
  const nameOf = (file: SourceFile): string => (missing.has(file.rel) ? `${languageInfo(file.language).name}, grammar missing` : languageInfo(file.language).name);
  for (const file of unread) byLanguage.set(nameOf(file), (byLanguage.get(nameOf(file)) ?? 0) + 1);
  for (const [name, count] of others) byLanguage.set(name, (byLanguage.get(name) ?? 0) + count);
  const artifacts = context.artifacts;
  if (byLanguage.size > 0) {
    const listed = [...byLanguage.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => `${name} (${plural(count, "file")})`);
    return abstain("unsupported-language", `written in ${listed.join(", ")}; Lockstep has no reader for ${byLanguage.size === 1 ? "it" : "them"}`, unread.map((file) => ({ file: file.rel, line: 1 })));
  }
  if (artifacts && artifacts.compiled + artifacts.minified + artifacts.declarations > 0) {
    const parts = [
      artifacts.compiled ? plural(artifacts.compiled, "compiled artifact") : "",
      artifacts.minified ? plural(artifacts.minified, "minified bundle") : "",
      artifacts.declarations ? plural(artifacts.declarations, "type declaration file") : "",
    ].filter(Boolean);
    return abstain("binary-distribution", `the package ships ${parts.join(", ")} and no source to read`);
  }
  if (artifacts?.codegenPlugin || artifacts?.gitmodules) {
    return artifacts.codegenPlugin
      ? abstain("build-time-generated", `${artifacts.codegenPlugin.file}:${artifacts.codegenPlugin.line} generates the code at build time and no generated source is checked in`, [artifacts.codegenPlugin])
      : abstain("build-time-generated", "the code lives in a git submodule (.gitmodules) that is not checked out");
  }
  return abstain("no-source-in-repo", "no source file in a language Lockstep reads");
}

/** The pass-through sites, each once: two producers (the old extractors and the evaluator) may name the same method. */
function publicPassThrough(signals: JudgeSignals | undefined): SourceRef[] {
  const seen = new Map<string, SourceRef>();
  for (const site of signals?.passThrough ?? []) {
    const key = `${site.file}:${site.line}`;
    if (!seen.has(key)) seen.set(key, site);
  }
  return [...seen.values()];
}

/**
 * The judgment rule. Rule 1 (the worker failed or the deadline passed) is set by isolate.ts, never here.
 * 2 nothing in a language with a frontend; 3 an answer key with rows read at ANSWER_KEY_HIGH; 4 nothing read and
 * nothing unread (a code-generation plugin, or path literals with no request, name the reason when no
 * other evidence does); 5 graph share at GRAPH_SHARE_MIN; 6 generic-client evidence (URL-taking public
 * methods at least as many as the read requests) or dynamic-dispatch evidence, and graphql evidence when no
 * request was read; 7 call-style-unread. Generic-client needs the URL-taking public methods to be at least as many
 * as the per-endpoint sites, read or unread with a known route.
 */
export function judge(model: Omit<SdkModel, "abstain">, context: JudgeContext): Judgment {
  const signals = context.signals;
  const missing = new Set(context.grammarMissing ?? []);
  const readable = context.files.filter((file) => frontendIn(context, file.language) !== "none" && !missing.has(file.rel));
  if (readable.length === 0) return nothingReadable(context);
  if (keyJudges(model)) return { judged: true, basis: judgedBasis(model) };
  const passThrough = publicPassThrough(signals);
  if (model.sites.graph === 0 && model.unread.length === 0) {
    if (signals?.graphql.length) return abstain("graphql", `requests go to a GraphQL endpoint (${where(signals.graphql)}); there is no per-endpoint surface to read`, signals.graphql);
    if (passThrough.length) return abstain("generic-client", `public methods take a URL from the caller and send it (${where(passThrough)}); the SDK has no per-endpoint surface`, passThrough);
    if (signals?.dynamicDispatch.length) return abstain("dynamic-dispatch", `routes are built at run time (${where(signals.dynamicDispatch)})`, signals.dynamicDispatch);
    const plugin = context.artifacts?.codegenPlugin;
    if (plugin) return abstain("build-time-generated", `${plugin.file}:${plugin.line} generates the code at build time and no request was found in the checked-in source`, [plugin]);
    if (model.sites.witnessedUnread > 0) {
      return abstain("call-style-unread", `no request was read, and ${plural(model.sites.witnessedUnread, "path literal")} in ${plural(readable.length, "file")} name routes in a call style Lockstep does not read`);
    }
    return abstain("no-http-sites", `${plural(readable.length, "file")} read and nothing that sends a request was found`);
  }
  if (model.graphShare >= GRAPH_SHARE_MIN) return { judged: true, basis: judgedBasis(model) };
  const share = `${model.sites.graph} of ${model.sites.package} sites read`;
  // A transport class with a public get(url) next to many read endpoints is not a generic client: the
  // URL-taking methods must be at least as many as the requests that were read.
  // The evaluator lists a GraphQL client's document sends as unread transport calls: with nothing read and
  // GraphQL evidence, those calls are the GraphQL surface, not a call style left unread.
  if (model.sites.graph === 0 && signals?.graphql.length) return abstain("graphql", `${share}; requests go to a GraphQL endpoint (${where(signals.graphql)}); there is no per-endpoint surface to read`, signals.graphql);
  // Per-endpoint call sites the reader could not read still are a per-endpoint surface: a class whose methods each
  // pass a route to an untyped this.inner.get(url) is a call style left unread, never a generic client.
  const routed = model.unread.filter((site) => site.pathPrefix !== undefined).length;
  if (passThrough.length && passThrough.length >= model.sites.graph + routed) return abstain("generic-client", `${share}; public methods take a URL from the caller and send it (${where(passThrough)})`, passThrough);
  if (signals?.dynamicDispatch.length) return abstain("dynamic-dispatch", `${share}; routes are built at run time (${where(signals.dynamicDispatch)})`, signals.dynamicDispatch);
  const callees = new Map<string, number>();
  for (const site of model.unread) callees.set(site.callee || site.reason, (callees.get(site.callee || site.reason) ?? 0) + 1);
  const top = [...callees.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2);
  const topText = top.length ? `; most unread calls go through ${top.map(([callee, count]) => `${callee} (${count})`).join(" and ")}` : "";
  const witnessed = model.sites.witnessedUnread ? `, ${plural(model.sites.witnessedUnread, "path literal")} with no request read` : "";
  return abstain("call-style-unread", `${share}${witnessed}, under the ${GRAPH_SHARE_MIN} bar${topText}`, model.unread.slice(0, 10).map((site) => site.site));
}
