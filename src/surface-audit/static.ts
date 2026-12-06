// The static inventory of a hand-built surface (design PR 9 section 4.7): the tools or commands a CLI or MCP
// source declares (DeclRules over PR 4 ProgramFacts), each linked to the requests its handler sends; the
// default hosts the source falls back to; and a spec the source ships and builds its tools from at run time.
//
// Local files only: no network, no child process. The PR 4 read runs in its worker (readSdkIsolated) beside the
// program facts, so the two reads of the source overlap.
import type { LanguageId } from "../lang.js";
import { asVerb, cleanPath, routeShape } from "../match/route.js";
import { localRepoView } from "../org/repo-view.js";
import type { GeneratorFingerprint } from "../read/dialects/fingerprint.js";
import { dottedText } from "../read/eval/program.js";
import type { Expr, FnIR, ProgramFacts } from "../read/facts.js";
import { programFactsOf, requestsReachedBy, sendsOfFunction, type ReadResult } from "../read/index.js";
import { readSdkSized } from "../read/sized.js";
import type { GeneratorInfo } from "../read/inputs.js";
import { embeddedSpecReader } from "../read/manifests/embedded-spec.js";
import { requestId, segmentsOf, type RequestFact, type SdkModel, type SourceRef } from "../read/model.js";
import type { ReferenceModel } from "../read/reference.js";
import { TABLE_RULES } from "../read/tables.js";
import { eachExpr, matchDeclarations, type DeclMatch } from "./decl/match.js";
import type { DefaultHost, SurfaceEntry, SurfaceInventory } from "./types.js";

/** What buildInventory reads. The signature is T0's (design section 1 names the function, section 3 gives none). */
export interface InventoryInput {
  kind: "cli" | "mcp";
  label: string;
  /** A local checkout. */
  root: string;
  reference?: ReferenceModel;
  siblings?: readonly SdkModel[];
  deadlineMs?: number;
}

/**
 * Entries from ProgramFacts, linked to request facts; default hosts; a bundled spec. Returns the PR 4 read
 * it was built on, so auditSurface derives claims from the same read instead of reading the source again.
 * The returned read's model is the inventory's model: the read's own facts, plus the facts a handler reaches
 * that the read kept nowhere (a tool handler written as a lambda) and the operations of a bundled spec.
 */
export async function buildInventory(input: InventoryInput): Promise<{ inventory: SurfaceInventory; read: ReadResult }> {
  const [programs, read] = await Promise.all([
    programFactsOf(input.root),
    readSdkSized(input.root, {
      kind: input.kind,
      label: input.label,
      ...(input.siblings ? { siblings: input.siblings } : {}),
      ...(input.reference ? { reference: input.reference } : {}),
      ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
    }),
  ]);
  const facts = programs.facts;
  const linker = new Linker(read, facts);
  const entries = mergeEntries(matchDeclarations(facts).map((match) => linker.entry(match)));
  for (const entry of linker.tableEntries(entries, input.kind)) entries.push(entry);

  const scan = scanLiterals(facts);
  const bundled = await bundledSpec(input.root, scan.texts, entries.length === 0);
  // The spec's operations are the surface's entries only when the source declares none of its own: a server that
  // builds its tools from the spec at run time (Notion). A CLI generated from a spec it keeps beside the code
  // (ldcli) already lists its commands, so its spec is recorded and not turned into entries a second time.
  if (bundled && !entries.length) {
    const language: LanguageId = facts[0]?.language ?? "ts";
    const names = new Set<string>();
    for (const operation of bundled.operations) {
      const fact = bundledFact(operation, bundled.file, language);
      if (!fact || names.has(fact.impl)) continue;
      names.add(fact.impl);
      linker.extra.set(fact.id, fact);
      entries.push({ kind: input.kind === "mcp" ? "tool" : "command", name: fact.impl, at: fact.site, inputs: [], requests: [fact.id], source: "bundled-spec" });
    }
  }

  const model: SdkModel = linker.extra.size ? { ...read.model, requests: [...read.model.requests, ...linker.extra.values()] } : read.model;
  const inventory: SurfaceInventory = {
    schema: "lockstep.surface-inventory/v1",
    surface: input.kind === "mcp" ? `mcp:${input.label}` : `cli:${input.label}`,
    kind: input.kind,
    label: input.label,
    entries,
    defaultHosts: scan.hosts,
    ...(bundled ? { bundledSpec: { file: bundled.file, operations: bundled.operations.length, ...(bundled.specVersion ? { specVersion: bundled.specVersion } : {}) } } : {}),
    model,
    mode: { static: true, blackbox: "none" },
  };
  return { inventory, read: model === read.model ? read : { ...read, model } };
}

// ---------------------------------------------------------------------------------------------------------------
// Linking an entry to the requests it reaches.

const DELEGATE_PREFIX = "delegate:";

class Linker {
  /** Facts a handler reaches that the read kept nowhere, by id. */
  readonly extra = new Map<string, RequestFact>();
  private readonly reach = new Map<ProgramFacts, (fnId: string) => RequestFact[]>();
  private readonly bySite = new Map<string, RequestFact[]>();
  private readonly byId = new Map<string, RequestFact>();
  private readonly generator: GeneratorInfo | undefined;

  constructor(
    readonly read: ReadResult,
    readonly programs: readonly ProgramFacts[],
  ) {
    for (const fact of read.model.requests) {
      this.byId.set(fact.id, fact);
      const key = `${fact.site.file}:${fact.site.line}`;
      const list = this.bySite.get(key) ?? [];
      list.push(fact);
      this.bySite.set(key, list);
    }
    const generator = read.model.generator;
    this.generator = generator ? { name: generator.name as GeneratorInfo["name"], ...(generator.version ? { version: generator.version } : {}), evidence: [] } : undefined;
  }

  private reachOf(program: ProgramFacts): (fnId: string) => RequestFact[] {
    let reach = this.reach.get(program);
    if (!reach) {
      reach = requestsReachedBy(program, this.generator);
      this.reach.set(program, reach);
    }
    return reach;
  }

  /** The read's fact for a fact the summaries emit again: same site, same shape. */
  private known(fact: RequestFact): RequestFact | undefined {
    return (this.bySite.get(`${fact.site.file}:${fact.site.line}`) ?? []).find((candidate) => candidate.shape === fact.shape);
  }

  /** Every request the handler sends itself, reaches through calls, or reaches inside its own lines (a delegated SDK call). */
  handlerRequests(handler: FnIR, program: ProgramFacts): RequestFact[] {
    const out = new Map<string, RequestFact>();
    for (const fact of sendsOfFunction(this.read, handler)) out.set(fact.id, fact);
    for (const fact of this.reachOf(program)(handler.id)) {
      const known = this.known(fact);
      if (known) out.set(known.id, known);
      else {
        const kept = this.extra.get(fact.id) ?? fact;
        this.extra.set(kept.id, kept);
        out.set(kept.id, kept);
      }
    }
    for (const fact of this.read.model.requests) {
      if (fact.site.file === handler.file && fact.site.line >= handler.at.line && fact.site.line <= handler.endLine) out.set(fact.id, fact);
    }
    return [...out.values()];
  }

  entry(match: DeclMatch): SurfaceEntry {
    const requests = new Map<string, RequestFact>();
    if (match.handler) for (const fact of this.handlerRequests(match.handler, match.program)) requests.set(fact.id, fact);
    let tableUnread = 0;
    for (const method of this.read.model.methods) {
      if (method.callPath !== match.name) continue;
      tableUnread += method.unread;
      for (const id of method.requests) {
        const fact = this.byId.get(id);
        if (fact) requests.set(id, fact);
      }
    }
    const facts = [...requests.values()];
    const delegated = facts.map((fact) => fact.via[0]).find((step) => step?.rule.startsWith(DELEGATE_PREFIX));
    const entry: SurfaceEntry = {
      kind: match.kind,
      name: match.name,
      at: match.at,
      ...(match.description ? { description: match.description } : {}),
      inputs: match.inputs,
      ...(match.hints ? { hints: match.hints } : {}),
      requests: facts.map((fact) => fact.id),
      ...(delegated ? { delegates: { sibling: delegated.rule.slice(DELEGATE_PREFIX.length), callPath: delegated.symbol ?? "" } } : {}),
      source: "declared",
    };
    if (!facts.length) entry.unlinked = this.unlinkedReason(match, tableUnread);
    return entry;
  }

  /** Why an entry reaches no request: no handler; an unread site inside the handler; else a tool that calls no API. */
  private unlinkedReason(match: DeclMatch, tableUnread: number): NonNullable<SurfaceEntry["unlinked"]> {
    const handler = match.handler;
    if (!handler) return "handler-not-found";
    const unread = this.read.model.unread.find((site) => site.site.file === handler.file && site.site.line >= handler.at.line && site.site.line <= handler.endLine);
    if (unread) return unread.reason;
    if (tableUnread > 0) return "unresolved-callee";
    return "local-only";
  }

  /** Commands and tools a route table names (PR 4 table rows) that no DeclRule declared: source "table". */
  tableEntries(declared: readonly SurfaceEntry[], kind: "cli" | "mcp"): SurfaceEntry[] {
    const tableRules = new Set(TABLE_RULES.map((rule) => rule.id));
    const names = new Set(declared.map((entry) => entry.name));
    const out: SurfaceEntry[] = [];
    for (const method of this.read.model.methods) {
      if (names.has(method.callPath)) continue;
      const facts = method.requests.map((id) => this.byId.get(id)).filter((fact): fact is RequestFact => fact !== undefined);
      const first = facts[0];
      if (!first || !facts.every((fact) => tableRules.has(fact.via[0]?.rule ?? ""))) continue;
      names.add(method.callPath);
      out.push({ kind: kind === "mcp" ? "tool" : "command", name: method.callPath, at: first.site, inputs: [], requests: facts.map((fact) => fact.id), source: "table" });
    }
    return out;
  }
}

/** One entry per kind and name: a tool registered twice (two transports) keeps the first place and every request. */
function mergeEntries(entries: readonly SurfaceEntry[]): SurfaceEntry[] {
  const byName = new Map<string, SurfaceEntry>();
  for (const entry of entries) {
    const key = `${entry.kind}\u0000${entry.name}`;
    const known = byName.get(key);
    if (!known) {
      byName.set(key, { ...entry, requests: [...entry.requests] });
      continue;
    }
    for (const id of entry.requests) if (!known.requests.includes(id)) known.requests.push(id);
    if (known.requests.length) delete known.unlinked;
    if (known.description === undefined && entry.description !== undefined) known.description = entry.description;
    if (!known.hints && entry.hints) known.hints = entry.hints;
    if (!known.inputs.length) known.inputs = entry.inputs;
  }
  return [...byName.values()];
}

// ---------------------------------------------------------------------------------------------------------------
// Default hosts.

/**
 * A name that holds a base URL (design 4.7: /base.?url|api.?url|host|endpoint|server/i), read on the name's last
 * word so that SERVER_CARD_SCHEMA or docsUrl do not count: baseUrl, API_URL, apiHost, NETLIFY_API, endpoint.
 */
const BASE_NAME = /base.?ur[li]|api.?ur[li]/i;
const BASE_LAST_WORD = /^(host|endpoint|server|api|base|origin)$/i;
/** A host no one outside the machine reaches: never a default host to probe. */
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])(:\d+)?$/i;

function isBaseName(name: string): boolean {
  if (BASE_NAME.test(name)) return true;
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean);
  return BASE_LAST_WORD.test(words[words.length - 1] ?? "");
}
const ABSOLUTE_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s"'`]*)?$/i;
/** Calls that read the environment with a fallback: os.environ.get("X", "https://..."), os.getenv, Go os.Getenv. */
const ENV_CALL = /(?:^|\.)(?:environ\.get|getenv|Getenv|LookupEnv|env\.get|get_env)$/;
/** Field chains that read the environment: the Node environment object, Deno.env, import.meta.env. */
const ENV_FIELD = /^(?:process\.env|import\.meta\.env|Deno\.env)\.([A-Za-z_]\w*)$/;

interface UrlLiteral {
  url: string;
  at: SourceRef;
}

/** The variable an expression reads from the environment, if it does. */
function envName(expr: Expr): string | undefined {
  if (expr.k === "field") return ENV_FIELD.exec(dottedText(expr) ?? "")?.[1];
  if (expr.k === "call") {
    const callee = dottedText(expr.callee);
    const first = expr.args[0]?.value;
    if (callee && ENV_CALL.test(callee) && first?.k === "lit") return first.v;
  }
  return undefined;
}

/** Absolute URL literals an expression may evaluate to: itself, a conditional arm, an env read's fallback argument. */
function urlLiterals(expr: Expr | undefined, depth = 0): UrlLiteral[] {
  if (!expr || depth > 4) return [];
  if (expr.k === "lit") return ABSOLUTE_URL.test(expr.v) ? [{ url: expr.v, at: expr.at }] : [];
  if (expr.k === "cond") return expr.branches.flatMap((branch) => urlLiterals(branch, depth + 1));
  if (expr.k === "call" && envName(expr) !== undefined) return expr.args.slice(1).flatMap((arg) => urlLiterals(arg.value, depth + 1));
  return [];
}

/** The env variable a value reads beside its URL: an env field ?? "https://...", os.getenv("X", "https://..."). */
function envOverrideOf(expr: Expr, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  const own = envName(expr);
  if (own) return own;
  if (expr.k === "cond") {
    for (const branch of expr.branches) {
      const found = envOverrideOf(branch, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/**
 * Default hosts (design 4.7): absolute http(s) literals used as a base URL default, that is an assignment, a
 * constant or a parameter default whose name says base URL, or the fallback arm of an environment read. Also
 * every string literal of the programs, for the bundled spec check.
 */
function scanLiterals(programs: readonly ProgramFacts[]): { hosts: DefaultHost[]; texts: Set<string> } {
  const hosts = new Map<string, DefaultHost>();
  const texts = new Set<string>();
  const add = (value: Expr, envOnly: boolean): void => {
    const override = envOverrideOf(value);
    if (envOnly && override === undefined) return;
    for (const literal of urlLiterals(value)) {
      const host = hostOf(literal.url);
      if (!host || LOOPBACK.test(host)) continue;
      const key = `${literal.url}\u0000${literal.at.file}:${literal.at.line}`;
      const known = hosts.get(key);
      if (known) {
        if (!known.envOverride && override) known.envOverride = override;
        continue;
      }
      hosts.set(key, { url: literal.url, host, at: literal.at, ...(override ? { envOverride: override } : {}) });
    }
  };
  const named = (name: string, value: Expr | undefined): void => {
    if (value && isBaseName(name)) add(value, false);
  };
  for (const program of programs) {
    for (const fn of program.fns) {
      for (const assign of fn.assigns) named(assign.target, assign.value);
      for (const param of fn.params) named(param.name, param.default);
    }
    for (const [key, value] of Object.entries(program.constants)) named(key.slice(key.lastIndexOf("#") + 1), value);
    for (const cls of program.classes) {
      for (const field of cls.fields) named(field.name, field.value);
      for (const [name, value] of Object.entries(cls.constants)) named(name, value);
    }
    eachExpr(program, (expr) => {
      if (expr.k === "lit") texts.add(expr.v);
      // The fallback arm of an env read, whatever the name: (env.API ?? "https://x") + path.
      if (expr.k === "cond" || (expr.k === "call" && envName(expr) !== undefined)) add(expr, true);
    });
  }
  return { hosts: [...hosts.values()].sort((a, b) => a.at.file.localeCompare(b.at.file) || a.at.line - b.at.line || a.url.localeCompare(b.url)), texts };
}

// ---------------------------------------------------------------------------------------------------------------
// A bundled spec (PR 2 manifest kind "embedded-spec"): Notion's local MCP server reads scripts/notion-openapi.json
// at start and makes one tool per operation.

interface BundledSpec {
  file: string;
  specVersion?: string;
  operations: Array<{ verb: string; path: string; operationId?: string; line?: number }>;
}

const NO_GENERATOR: GeneratorFingerprint = { generator: "unknown", confidence: "none", markers: [], also: [] };
const SPEC_MAX_BYTES = 20 * 1024 * 1024;

/**
 * The first embedded spec the source refers to by file name (a string literal holding the name), or, when the
 * source declares no entry at all, the first embedded spec. Operation ids come from a JSON spec's own
 * operationId keys; the embedded-spec reader lists verbs and paths only.
 */
async function bundledSpec(root: string, texts: ReadonlySet<string>, noEntries: boolean): Promise<BundledSpec | undefined> {
  const view = localRepoView(root);
  const candidates = embeddedSpecReader.applies(NO_GENERATOR, await view.list());
  const referenced = (path: string): boolean => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    for (const text of texts) if (text.includes(name)) return true;
    return false;
  };
  const ordered = [...candidates.filter(referenced), ...(noEntries ? candidates.filter((path) => !referenced(path)) : [])];
  for (const path of ordered) {
    let manifest;
    try {
      manifest = await embeddedSpecReader.read(view, path);
    } catch {
      continue;
    }
    if (!manifest?.operations?.length) continue;
    const ids = /\.json$/i.test(path) ? await operationIds(view, path) : new Map<string, string>();
    return {
      file: path,
      ...(manifest.specVersion ? { specVersion: manifest.specVersion } : {}),
      operations: manifest.operations.map((operation) => {
        const id = ids.get(`${operation.verb.toUpperCase()} ${operation.path}`) ?? operation.operationId;
        return { verb: operation.verb, path: operation.path, ...(id ? { operationId: id } : {}), ...(operation.line !== undefined ? { line: operation.line } : {}) };
      }),
    };
  }
  return undefined;
}

async function operationIds(view: ReturnType<typeof localRepoView>, path: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const text = await view.read(path, { maxBytes: SPEC_MAX_BYTES });
    const document = text ? (JSON.parse(text) as { paths?: Record<string, Record<string, { operationId?: unknown } | undefined> | undefined> }) : undefined;
    for (const [route, item] of Object.entries(document?.paths ?? {})) {
      for (const [method, operation] of Object.entries(item ?? {})) {
        if (typeof operation?.operationId === "string") out.set(`${method.toUpperCase()} ${route}`, operation.operationId);
      }
    }
  } catch {
    // An unreadable spec gives entries named by verb and path.
  }
  return out;
}

/** The request a bundled spec's operation stands for: what the surface sends when its tool of that name is called. */
function bundledFact(operation: BundledSpec["operations"][number], file: string, language: LanguageId): RequestFact | undefined {
  const verb = asVerb(operation.verb);
  const cleaned = cleanPath(operation.path);
  if (!verb || !cleaned) return undefined;
  const pathTemplate = cleaned.path;
  const shape = routeShape(verb, pathTemplate);
  const site: SourceRef = { file, line: operation.line ?? 1 };
  const impl = operation.operationId ?? `${verb} ${pathTemplate}`;
  return {
    id: requestId({ site, verb, shape, impl }),
    verb,
    pathTemplate,
    shape,
    segments: segmentsOf(pathTemplate),
    prefixUnknown: false,
    ...(operation.operationId ? { operationId: operation.operationId } : {}),
    query: cleaned.query,
    body: [],
    paramsOpen: true,
    impl,
    site,
    via: [{ at: site, rule: "bundled-spec" }],
    provenance: { verb: "manifest", path: "manifest", ...(operation.operationId ? { operationId: "manifest" as const } : {}) },
    alternatives: 1,
    language,
    region: `file:${file}`,
  };
}
