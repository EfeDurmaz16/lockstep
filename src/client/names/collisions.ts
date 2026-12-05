/**
 * Per-target spelling (design-pr3 3.9 and 4.11). The canonical plan says what
 * an operation is called before any target spells it; this file turns it into
 * the identifier each target emits and settles collisions inside each
 * namespace against the names the target's runtime owns and against pins.
 *
 * TEMPORARY DUPLICATE, for two stages only. The ladders below are copies of
 * the ones that decide names today, moved here by copy and not redesigned
 * (design-pr3 cut C9):
 *
 *   ts, python   takeResourceAlias, resourceAliasMaps, surfaceNs, nsIdentOf,
 *                accessorIdent, nsPagerName (src/legacy-emit/plan.ts)
 *   params       uniqueParamNames and pythonSemanticInputs (src/legacy-emit/plan.ts)
 *   go           the service and method ladder generateGoKit (src/go/emit.ts) ran itself
 *   cli          cliNames and FlagNames (src/cli-kit/model.ts)
 *   mcp          the server tool names of buildMcpServerPlan (src/mcp-server.ts) and
 *                classicToolName (src/legacy-emit/plan.ts)
 *
 * The originals still decide what a kit says until stage m1-switch points the
 * emitters at the ClientModel and deletes them. Helpers here carry their own
 * names (memberAlias, cliKebab, toolSnake, ...) so the copy adds no duplicate
 * function name while both exist. The parity test (test/client-names-parity.test.ts)
 * proves the copy gives the names the originals give.
 *
 * Pure: no file read, no environment, no module state. Operations are visited
 * in graph order; a pinned name always wins its slot.
 */
import type { HttpMethod, OperationKind } from "../../ir.js";
import { IDEMPOTENCY_HEADER } from "../../ir.js";
import { jsIdent, pyIdent } from "../../ident.js";
import type { OperationKey } from "../../match/key.js";
import type { ApiGraph, ParamLocation, TypeDecl, TypeId } from "../../graph/types.js";
import type { OperationContract, TargetSymbol, WireField } from "../model.js";
import {
  CLI_BUILTINS,
  CLI_GLOBAL_FLAGS,
  GENERATED_ERROR_TYPES,
  GENERATED_PY_RUNTIME_TYPES,
  GENERATED_TS_RUNTIME_TYPES,
  JS_CLIENT_MEMBERS,
  PY_CLIENT_MEMBERS,
  PY_MODULE_TYPE_NAMES,
  PY_OPERATION_CONTROL_NAMES,
  PY_TYPE_RESERVED,
  TS_MODULE_TYPE_NAMES,
  TS_OPERATION_CONTROL_NAMES,
  TS_TYPE_RESERVED,
  type TargetId,
  type TargetProfile,
} from "../targets/registry.js";
import { flatIdent, type CanonicalName, type CanonicalPlan, type NameRule } from "./solve.js";
import { cliTree, type CliFlagChoice, type CliTreeRow, type CliVerbRule } from "../cli-verbs.js";
import { camel, pascal, words } from "./words.js";

/** What the moved ladders read of one operation, beside its canonical name. One row per operation, in graph order. */
export interface SpellRow {
  readonly key: OperationKey;
  readonly operationId: string;
  readonly idAuthored: boolean;
  readonly method: HttpMethod;
  /** The wire path: no query, no fragment. */
  readonly path: string;
  /** Path parameter wire names in declared order. */
  readonly pathParams: readonly string[];
  /** A GraphQL field and the type the schema grouped it under. */
  readonly graphql?: { readonly field: string; readonly resource: string };
  readonly stream: boolean;
  /** The SDKs page through this list (the isPageable rule). */
  readonly pageable: boolean;
  /** Go answers rows for it (returnsRows in src/go/emit.ts). */
  readonly rows: boolean;
  /** Go emits an AutoPaging iterator for it: pageable, and the result is a JSON value. */
  readonly goPager: boolean;
  /** The graph's kind of the operation; the standard CLI tree reads it (src/client/cli-verbs.ts). */
  readonly kind?: OperationKind;
}

/**
 * The context the ladders need beyond the canonical plan. Go, the CLI, MCP and
 * docs spell from the TypeScript names, as their emitters do today, so `ts` is
 * required for them; MCP also needs the server slug its tool names start with.
 */
export interface SpellContext {
  readonly rows: readonly SpellRow[];
  readonly ts?: ReadonlyMap<OperationKey, TargetSymbol>;
  readonly mcpSlug?: string;
  /**
   * The CLI tree to spell (design-pr7 5.5). "flat" (the default): `<group> <command>` from the TypeScript names,
   * the only layout the legacy CLI renderer dispatches. "standard": nested groups from the route and the standard
   * verb per kind (src/client/cli-verbs.ts), every flat spelling kept as an alias (decision D6).
   */
  readonly cliTree?: "flat" | "standard";
  /** lockstep.yaml `cli.verbs`: "standard" lets the standard tree replace names a lockfile pins (decision D6). */
  readonly cliVerbs?: "pinned" | "standard";
}

/** The handwritten pager pair a namespace with one pageable list gets. */
const PAGER_FIRST = { ts: "paginate", python: "paginate" } as const;
const PAGER_OLD = { ts: "listAll", python: "list_all" } as const;
/** MCP tool names: the protocol's limit. */
const TOOL_MAX = 64;

export type MemberTarget = "ts" | "python";

/* ------------------------------------------------------------------------
 * Small identifier rules, copied from the files named above.
 * --------------------------------------------------------------------- */

/** camelToSnake (src/legacy-emit/plan.ts). */
export function snakeOfCamel(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

/** tsMemberIdent (src/client/names/words.ts) for one raw string. A trailing underscore survives. */
function tsMemberOf(raw: string): string {
  let value = raw.replace(/[^A-Za-z0-9_$]/g, "_").replace(/_+/g, "_").replace(/^_+/, "");
  if (!value) value = "op";
  if (/^[0-9]/.test(value)) value = `op${value[0]!.toUpperCase()}${value.slice(1)}`;
  return value === "constructor" ? "construct" : value;
}

/** aliasIdent: a method is a class member; TypeScript reserves no word there, Python does. */
function memberAlias(raw: string, target: MemberTarget): string {
  return target === "python" ? pyIdent(snakeOfCamel(raw)) : tsMemberOf(raw);
}

/** uniqueIdent (src/legacy-emit/shared.ts): `_2`, `_3` until free. Takes the name. */
export function takeCounted(base: string, used: Set<string>): string {
  let ident = base || "op";
  let n = 2;
  while (used.has(ident)) {
    ident = `${base}_${n}`;
    n += 1;
  }
  used.add(ident);
  return ident;
}

/** reserveClientMember (src/legacy-emit/shared.ts). */
export function clearOfMembers(name: string, reserved: ReadonlySet<string>): string {
  if (!reserved.has(name)) return name;
  let n = 2;
  let out = `${name}_${n}`;
  while (reserved.has(out)) {
    n += 1;
    out = `${name}_${n}`;
  }
  return out;
}

/** camelSeg and pascalSeg (src/client/names/overlay.ts). */
function pascalWord(raw: string): string {
  const parts = raw.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Root";
  const camelled = parts.map((part, index) => {
    const lower = part.toLowerCase();
    return index === 0 ? lower : `${lower[0]?.toUpperCase() ?? ""}${lower.slice(1)}`;
  }).join("");
  return `${camelled[0]?.toUpperCase() ?? ""}${camelled.slice(1)}`;
}

/** nsIdentOf: the client property a resource is stored under, and the flat namespace the SDKs key a resource class on. */
export function namespaceOf(resource: string, target: MemberTarget): string {
  return target === "python"
    ? clearOfMembers(pyIdent(snakeOfCamel(resource)), PY_CLIENT_MEMBERS)
    : clearOfMembers(jsIdent(resource), JS_CLIENT_MEMBERS);
}

/** accessorIdent: the member a parent resource exposes for a child namespace. */
export function childAccessor(segment: string, target: MemberTarget): string {
  const ident = memberAlias(segment, target);
  return ident === (target === "python" ? "_client" : "client") ? `${ident}_` : ident;
}

/** nsPagerName: one pageable list keeps `paginate`; several get `paginate<Alias>` each. */
function namespacePager(target: MemberTarget, alias: string, single: boolean): string {
  if (single) return PAGER_FIRST[target];
  const upper = alias.replace(/[^A-Za-z0-9]+(.)/g, (_, c: string) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
  return target === "python" ? `paginate_${alias}` : `paginate${upper}`;
}

function lastPathWord(row: SpellRow): string {
  if (row.graphql) return row.graphql.field;
  const last = row.path.split("/").filter(Boolean).at(-1) ?? "";
  if (last.startsWith("{") && last.endsWith("}")) return last.slice(1, -1);
  return last.replace(/[{}]/g, "");
}

function routeIdent(path: string): string {
  return path.split("/").filter(Boolean).map((segment) => pascalWord(segment.replace(/[{}]/g, ""))).join("");
}

/** The Go module's exported-name rule: initialisms in one case, `V` before a digit. Its initialism list, not words.ts's; go/names.ts reads both from here. */
export const GO_LEGACY_INITIALISMS = new Set([
  "acl", "api", "ascii", "cpu", "css", "dns", "eof", "guid", "html", "http", "https", "id", "ip",
  "json", "lhs", "qps", "ram", "rhs", "rpc", "sla", "smtp", "sql", "ssh", "tcp", "tls", "ttl",
  "udp", "ui", "uid", "uuid", "uri", "url", "utf8", "vm", "xml", "xmpp", "xsrf", "xss", "sku", "sms",
]);
export function goLegacyExported(raw: string, fallback: string): string {
  const parts = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
  let name = parts.map((word) => (GO_LEGACY_INITIALISMS.has(word) ? word.toUpperCase() : word[0]!.toUpperCase() + word.slice(1))).join("");
  if (!name) name = fallback;
  if (/^[0-9]/.test(name)) name = `V${name}`;
  return name;
}

/** cli-kit kebab: a trailing `_` dropped, camelCase split, everything else one `-`. */
function cliKebab(raw: string): string {
  const out = raw
    .replace(/_+$/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return out || "x";
}

/** mcp-server.ts snakeName: marks dropped, camelCase split, everything else one `_`. */
export function toolSnake(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i")
    .replace(/ß/g, "ss")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase() || "api";
}

/** mcp-server.ts unique: cut to the limit, then `_2`, `_3` inside the limit. */
function takeCut(base: string, taken: Set<string>, max: number): string {
  const cut = base.slice(0, max);
  let name = cut;
  for (let index = 2; taken.has(name); index += 1) {
    const suffix = `_${index}`;
    name = `${cut.slice(0, max - suffix.length)}${suffix}`;
  }
  taken.add(name);
  return name;
}

/* ------------------------------------------------------------------------
 * Symbols.
 * --------------------------------------------------------------------- */

const PINNED_RULES: ReadonlySet<NameRule> = new Set(["lockfile", "config", "config.legacy", "extension"]);

function symbol(name: string, path: readonly string[], rule: NameRule, pinned: boolean, aliases?: readonly (readonly string[])[], namespace?: string): TargetSymbol {
  return Object.freeze({
    name,
    path: Object.freeze([...path]),
    rule,
    pinned,
    ...(aliases && aliases.length ? { aliases: Object.freeze(aliases.map((alias) => Object.freeze([...alias]))) } : {}),
    ...(namespace !== undefined ? { namespace } : {}),
  });
}

function canonicalOf(plan: CanonicalPlan, key: OperationKey): CanonicalName {
  const name = plan.names.get(key);
  if (!name) throw new Error(`spellTarget: the canonical plan has no name for ${key}`);
  return name;
}

/** The resource a row's namespace is named from: the GraphQL type, else the canonical chain joined. */
function namingResourceOf(row: SpellRow, name: CanonicalName): string {
  return row.graphql ? row.graphql.resource : flatIdent(name.resourcePath);
}

/* ------------------------------------------------------------------------
 * TypeScript and Python: resourceAliasMaps and takeResourceAlias.
 * --------------------------------------------------------------------- */

function takeMemberAlias(row: SpellRow, preferred: string, used: Set<string>, target: MemberTarget, fallbacks: readonly string[] | undefined): { name: string; step: 0 | 1 | 2 } {
  // The naming engine already settled every twin inside a namespace. What is left is a word the emitter itself owns
  // there (a pager, a stream helper, a child accessor), and the engine supplied the spellings to step to.
  if (fallbacks) {
    for (const raw of [preferred, ...fallbacks]) {
      const name = raw === preferred ? preferred : memberAlias(raw, target);
      if (name && !used.has(name)) {
        used.add(name);
        return { name, step: raw === preferred ? 0 : 1 };
      }
    }
    return { name: takeCounted(memberAlias(`${fallbacks.at(-1) ?? preferred}${routeIdent(row.path)}`, target), used), step: 2 };
  }
  const hint = lastPathWord(row);
  const authored = !row.idAuthored
    ? ""
    : target === "python"
      ? snakeOfCamel(row.operationId)
      : row.operationId
          .replace(/[-_]+([A-Za-z0-9])/g, (_, ch: string) => ch.toUpperCase())
          .replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase());
  const candidates = [
    preferred,
    authored,
    row.method,
    hint && hint.toLowerCase() !== preferred.toLowerCase() ? `${preferred}${pascalWord(hint)}` : "",
    hint ? `${row.method}${pascalWord(hint)}` : "",
    `${row.method}${routeIdent(row.path)}`,
  ].filter(Boolean);
  for (const raw of candidates) {
    const name = raw === preferred ? preferred : memberAlias(raw, target);
    if (name && !used.has(name)) {
      used.add(name);
      return { name, step: raw === preferred ? 0 : 1 };
    }
  }
  return { name: takeCounted(memberAlias(`${row.method}${routeIdent(row.path)}${row.pathParams.map((param) => pascalWord(param)).join("")}`, target), used), step: 2 };
}

function preferredMember(row: SpellRow, name: CanonicalName, target: MemberTarget): string {
  const raw = row.graphql ? memberAlias(row.graphql.field, target) : memberAlias(name.method, target);
  return target === "python" ? pyIdent(raw) : raw;
}

/** A pin the sanitizer would rewrite, or one that takes a runtime-owned member, is ignored and the ladder decides. */
function usableMemberPin(pin: string, target: MemberTarget): boolean {
  if (memberAlias(pin, target) !== pin && (target !== "ts" || jsIdent(pin) !== pin)) return false;
  if (pin === PAGER_FIRST[target] || pin === PAGER_OLD[target]) return false;
  return !(target === "ts" && pin === "client");
}

function memberLadder(plan: CanonicalPlan, target: MemberTarget, pins: ReadonlyMap<OperationKey, readonly string[]>, rows: readonly SpellRow[]): Map<OperationKey, TargetSymbol> {
  const entries = rows.map((row) => {
    const name = canonicalOf(plan, row.key);
    return { row, name, ns: namespaceOf(namingResourceOf(row, name), target) };
  });
  const usedByNs = new Map<string, Set<string>>();
  for (const entry of entries) if (!usedByNs.has(entry.ns)) usedByNs.set(entry.ns, new Set());
  const chosen = new Map<OperationKey, { name: string; rule: NameRule; pinned: boolean }>();
  // Pinned names are reserved before anything else, so an unpinned sibling's fallback can never steal one.
  for (const { row, ns } of entries) {
    const pin = pins.get(row.key)?.at(-1);
    if (pin === undefined || !usableMemberPin(pin, target)) continue;
    const used = usedByNs.get(ns)!;
    if (used.has(pin)) continue;
    used.add(pin);
    chosen.set(row.key, { name: pin, rule: "lockfile", pinned: true });
  }
  for (const { row, ns } of entries) {
    if (!row.pageable) continue;
    usedByNs.get(ns)!.add(PAGER_FIRST[target]).add(PAGER_OLD[target]);
  }
  for (const [ns, used] of usedByNs) {
    const pageable = entries.filter((entry) => entry.ns === ns && entry.row.pageable);
    if (pageable.length < 2) continue;
    for (const entry of pageable) used.add(namespacePager(target, chosen.get(entry.row.key)?.name ?? preferredMember(entry.row, entry.name, target), false));
  }
  // The emitted resource classes own helper members: the TypeScript backing field `client`, and the `iterate`
  // (TypeScript) or `stream` plus `iterate` (Python) helpers of a namespace with exactly one stream.
  for (const [ns, used] of usedByNs) {
    if (target === "ts") used.add("client");
    if (entries.filter((entry) => entry.ns === ns && entry.row.stream).length === 1) {
      used.add("iterate");
      if (target === "python") used.add("stream");
    }
  }
  // A child namespace is a member of its parent's class.
  for (const node of plan.nodes.values()) {
    const used = usedByNs.get(namespaceOf(node.resource, target));
    if (!used) continue;
    for (const child of node.children) {
      const segment = plan.nodes.get(child)?.segment;
      if (segment) used.add(childAccessor(segment, target));
    }
  }
  for (const { row, name, ns } of entries) {
    if (chosen.has(row.key)) continue;
    const used = usedByNs.get(ns)!;
    const preferred = preferredMember(row, name, target);
    const fallbacks = row.graphql ? undefined : name.fallbacks.map((list) => camel(list));
    const taken = takeMemberAlias(row, preferred, used, target, fallbacks);
    const rule: NameRule = taken.step === 0 ? name.rules.method : taken.step === 1 ? "collision" : "collision.fallback";
    chosen.set(row.key, { name: taken.name, rule, pinned: taken.step === 0 && name.pinned });
  }
  const out = new Map<OperationKey, TargetSymbol>();
  for (const { row, name, ns } of entries) {
    const picked = chosen.get(row.key)!;
    // A chain of more than one segment is reached through the client's field for the root namespace (its flat
    // namespace ident, as the SDK emitters declare it), then one accessor per segment below it.
    const chain = name.resourcePath.length > 1 && !row.graphql
      ? name.resourcePath.map((segment, at) => (at === 0 ? namespaceOf(segment, target) : childAccessor(segment, target)))
      : [ns];
    const alias = flatAliasOf(plan, name, target, usedByNs);
    out.set(row.key, symbol(picked.name, [...chain, picked.name], picked.rule, picked.pinned || PINNED_RULES.has(picked.rule), alias ? [alias] : undefined, ns));
  }
  return out;
}

/**
 * The flat spelling of a nested name, kept as a deprecated alias (decision 4), when the SDK can carry it: a
 * member on the flat namespace's class, which must hold operations of its own and sit above the nested
 * operation, under a name no member of that class holds. The class's members are its operations, its pagers
 * and helpers and its child namespace accessors (Square: `inventory.batchRetrieveChanges` is both a child
 * namespace and the flat spelling of `inventory.changes.batchRetrieve`, so there is no alias). An alias takes
 * its name, so a second alias that wants it has none either. Undefined: no alias.
 */
function flatAliasOf(plan: CanonicalPlan, name: CanonicalName, target: MemberTarget, usedByNs: ReadonlyMap<string, Set<string>>): string[] | undefined {
  if (!name.flat) return undefined;
  const namespace = namespaceOf(name.flat.resource, target);
  const member = memberAlias(name.flat.method, target);
  const used = usedByNs.get(namespace);
  const holder = plan.nodes.get(name.flat.resource)?.path;
  if (!used || !holder || used.has(member)) return undefined;
  if (holder.length >= name.resourcePath.length || holder.some((segment, at) => name.resourcePath[at] !== segment)) return undefined;
  used.add(member);
  return [namespace, member];
}

/* ------------------------------------------------------------------------
 * Go: the service field per TypeScript namespace, then the method ladder (goCandidates).
 * --------------------------------------------------------------------- */

/**
 * Go method names for an operation, best first; the last is the name TypeScript uses, the fallback when a shorter one
 * is taken. TypeScript falls back to the namespaced operationId when it cannot name an operation (GitHub's
 * actions/list-x becomes actions_listX); the service already groups the call, so Go drops the namespace and a prefix
 * that repeats the service. A read that answers one object, raw JSON or a file is a Get, an event stream a Stream.
 */
export function goCandidates(tsMethod: string, row: SpellRow, serviceField: string): string[] {
  const full = goLegacyExported(tsMethod, "Call");
  const namespaced = /^[A-Za-z][A-Za-z0-9]*_([a-z][A-Za-z0-9_]*)$/.exec(tsMethod);
  let method = namespaced && row.operationId.includes("/") ? goLegacyExported(namespaced[1]!, "Call") : full;
  if (method.length > serviceField.length && method.startsWith(serviceField) && /[A-Z]/.test(method.charAt(serviceField.length))) {
    method = method.slice(serviceField.length);
  }
  if (!row.rows && /^List(?=[A-Z0-9]|$)/.test(method)) method = `${row.stream ? "Stream" : "Get"}${method.slice(4)}`;
  return method === full ? [full] : [method, full];
}

/** The Go service field each TypeScript namespace becomes, in first-seen order. `Do` is the client's own method. */
export function goServiceFields(plan: CanonicalPlan, rows: readonly SpellRow[]): Map<string, string> {
  const fields = new Map<string, string>();
  const taken = new Set(["Do"]);
  for (const row of rows) {
    const ns = tsNamespaceOf(plan, row);
    if (fields.has(ns)) continue;
    let field = goLegacyExported(ns, "API");
    while (taken.has(field)) field = `${field}API`;
    taken.add(field);
    fields.set(ns, field);
  }
  return fields;
}

function tsSymbolOf(ts: ReadonlyMap<OperationKey, TargetSymbol>, key: OperationKey): TargetSymbol {
  const found = ts.get(key);
  if (!found) throw new Error(`spellTarget: no TypeScript name for ${key}`);
  return found;
}

/** The TypeScript namespace identifier: the flat one emitters key a resource class on, whatever the nesting. */
function tsNamespaceOf(plan: CanonicalPlan, row: SpellRow): string {
  return namespaceOf(namingResourceOf(row, canonicalOf(plan, row.key)), "ts");
}

function goLadder(plan: CanonicalPlan, pins: ReadonlyMap<OperationKey, readonly string[]>, context: SpellContext): Map<OperationKey, TargetSymbol> {
  const ts = context.ts;
  if (!ts) throw new Error("spellTarget go: the TypeScript names are required");
  const fields = goServiceFields(plan, context.rows);
  const methods = new Map<string, Set<string>>();
  const used = (field: string): Set<string> => {
    let set = methods.get(field);
    if (!set) methods.set(field, (set = new Set()));
    return set;
  };
  const out = new Map<OperationKey, TargetSymbol>();
  const pinned = new Set<OperationKey>();
  for (const row of context.rows) {
    const pin = pins.get(row.key)?.at(-1);
    if (row.graphql || pin === undefined || !/^[A-Z][A-Za-z0-9]*$/.test(pin)) continue;
    const field = fields.get(tsNamespaceOf(plan, row))!;
    if (used(field).has(pin)) continue;
    used(field).add(pin);
    if (row.goPager) used(field).add(`${pin}AutoPaging`);
    pinned.add(row.key);
    out.set(row.key, symbol(pin, [field, pin], "lockfile", true));
  }
  for (const row of context.rows) {
    // A GraphQL operation has no Go method.
    if (row.graphql || pinned.has(row.key)) continue;
    const tsName = tsSymbolOf(ts, row.key);
    const field = fields.get(tsNamespaceOf(plan, row))!;
    const service = used(field);
    const candidates = goCandidates(tsName.name, row, field);
    let method = candidates.find((name) => !service.has(name)) ?? candidates[candidates.length - 1]!;
    const first = method === candidates[0];
    while (service.has(method)) method = `${method}Op`;
    service.add(method);
    if (row.goPager) service.add(`${method}AutoPaging`);
    out.set(row.key, symbol(method, [field, method], first ? tsName.rule : "collision", first && tsName.pinned));
  }
  // TypeScript's flat deprecated alias (decision 4), on the Go service of the flat namespace, spelled by the same
  // method ladder. Aliases are named after every operation, so an alias never takes an operation's name; one
  // whose every candidate is taken has no alias.
  for (const row of context.rows) {
    const own = out.get(row.key);
    const alias = own ? tsSymbolOf(ts, row.key).aliases?.find((path) => path.length === 2) : undefined;
    if (!own || !alias) continue;
    const field = fields.get(alias[0]!);
    if (!field) continue;
    const service = used(field);
    const method = goCandidates(alias[1]!, row, field).find((name) => !service.has(name));
    if (!method) continue;
    service.add(method);
    out.set(row.key, symbol(own.name, own.path, own.rule, own.pinned, [[field, method]]));
  }
  // Rows are listed in graph order whatever was pinned first.
  return new Map(context.rows.flatMap((row) => (out.has(row.key) ? [[row.key, out.get(row.key)!] as const] : [])));
}

/* ------------------------------------------------------------------------
 * CLI: cliNames.
 * --------------------------------------------------------------------- */

function cliLadder(plan: CanonicalPlan, pins: ReadonlyMap<OperationKey, readonly string[]>, context: SpellContext): Map<OperationKey, TargetSymbol> {
  if (context.cliTree !== "standard") return flatCliLadder(plan, pins, context);
  // Under the standard tree the lockfile pins tree paths (`orders items create`), not `<group> <command>`. The
  // flat spelling the tree keeps as an alias is read from the TypeScript names alone, so a second generate
  // does not take a pinned tree verb for the flat command; a pinned path keeps its own slot in the tree.
  return standardCliLadder(plan, pins, context, flatCliLadder(plan, new Map(), context));
}

/** The NameRule a standard-tree verb rule is recorded as. */
const TREE_RULE: Record<Exclude<CliVerbRule, "canonical">, NameRule> = { kind: "crud", "path-action": "path.verb", collision: "collision" };

/**
 * The standard CLI tree (design-pr7 5.5, decision D6). A path the lockfile pins keeps its slot unless
 * `cli.verbs: standard`. Every other spelling the operation had (the flat `<group> <command>`, its flat
 * aliases, a pin the tree replaced) stays as an alias when no command or group of the tree owns it.
 */
function standardCliLadder(
  plan: CanonicalPlan,
  pins: ReadonlyMap<OperationKey, readonly string[]>,
  context: SpellContext,
  flat: ReadonlyMap<OperationKey, TargetSymbol>,
): Map<OperationKey, TargetSymbol> {
  const keepPins = context.cliVerbs !== "standard";
  const kebabPath = (path: readonly string[]): boolean => path.length > 0 && path.every((part) => /^[a-z0-9][a-z0-9-]*$/.test(part));
  const taken = new Map<OperationKey, readonly string[]>();
  if (keepPins) {
    const seen = new Set<string>();
    for (const row of context.rows) {
      const pin = pins.get(row.key);
      if (!pin || !kebabPath(pin) || seen.has(pin.join(" "))) continue;
      seen.add(pin.join(" "));
      taken.set(row.key, pin);
    }
  }
  const routes = new Map<string, number>();
  for (const row of context.rows) routes.set(`${row.method} ${row.path}`, (routes.get(`${row.method} ${row.path}`) ?? 0) + 1);
  const treeRows: CliTreeRow[] = context.rows.map((row) => {
    const name = plan.names.get(row.key)!;
    return {
      key: row.key,
      operationId: row.operationId,
      method: row.method,
      path: row.path,
      kind: row.kind ?? name.role,
      verb: name.verb,
      resource: name.resourcePath,
      ...(row.graphql || routes.get(`${row.method} ${row.path}`)! > 1 ? { shared: true } : {}),
      ...(name.rules.resource === "config" || name.rules.resource === "config.legacy" ? { configured: true } : {}),
    };
  });
  const placed = cliTree(treeRows, taken);
  const pathOf = (key: OperationKey): readonly string[] => taken.get(key) ?? placed.get(key)!.path;
  // Paths no alias may take: every command of the tree, and a path below a command. An alias may equal a group
  // (`gists star` once meant PUT /gists/{id}/star): the CLI runs it when the next word names no child.
  const leaves = new Set(context.rows.map((row) => pathOf(row.key).join(" ")));
  const claimed = new Set<string>();
  const out = new Map<OperationKey, TargetSymbol>();
  for (const row of context.rows) {
    const path = pathOf(row.key);
    const old = flat.get(row.key)!;
    const candidates = [old.path, ...(old.aliases ?? []), ...(!keepPins && pins.get(row.key) ? [pins.get(row.key)!] : [])];
    const aliases: (readonly string[])[] = [];
    for (const alias of candidates) {
      const joined = alias.join(" ");
      if (!kebabPath(alias) || joined === path.join(" ") || leaves.has(joined) || claimed.has(joined)) continue;
      if (alias.some((_, at) => at > 0 && leaves.has(alias.slice(0, at).join(" ")))) continue;
      claimed.add(joined);
      aliases.push(alias);
    }
    const pinned = taken.has(row.key);
    const place = placed.get(row.key);
    const rule: NameRule = pinned ? "lockfile" : place!.rule === "canonical" ? plan.names.get(row.key)!.rules.method : TREE_RULE[place!.rule];
    out.set(row.key, symbol(path.at(-1)!, path, rule, pinned, aliases));
  }
  return out;
}

/** cliNames: `<group> <command>`, the group the TypeScript namespace and the command its method. */
function flatCliLadder(plan: CanonicalPlan, pins: ReadonlyMap<OperationKey, readonly string[]>, context: SpellContext): Map<OperationKey, TargetSymbol> {
  const ts = context.ts;
  if (!ts) throw new Error("spellTarget cli: the TypeScript names are required");
  const groups = new Map<string, string>();
  const usedGroups = new Set<string>();
  const usedCommands = new Set<string>();
  const cliGroupOf = (ns: string): string => {
    let group = groups.get(ns);
    if (!group) {
      const base = (CLI_BUILTINS as readonly string[]).includes(cliKebab(ns)) ? `${cliKebab(ns)}-api` : cliKebab(ns);
      group = base;
      for (let i = 2; usedGroups.has(group); i += 1) group = `${base}-${i}`;
      usedGroups.add(group);
      groups.set(ns, group);
    }
    return group;
  };
  // Groups are named in first-seen order before any command, as cliNames names them row by row.
  for (const row of context.rows) cliGroupOf(tsNamespaceOf(plan, row));
  const out = new Map<OperationKey, TargetSymbol>();
  for (const row of context.rows) {
    const pin = pins.get(row.key)?.at(-1);
    if (pin === undefined || cliKebab(pin) !== pin) continue;
    const group = cliGroupOf(tsNamespaceOf(plan, row));
    if (usedCommands.has(`${group} ${pin}`)) continue;
    usedCommands.add(`${group} ${pin}`);
    // A pinned nested command keeps the flat alias the TypeScript name keeps.
    const aliases = tsSymbolOf(ts, row.key).aliases?.map((alias) => alias.map((part) => cliKebab(part)));
    out.set(row.key, symbol(pin, [group, pin], "lockfile", true, aliases));
  }
  for (const row of context.rows) {
    if (out.has(row.key)) continue;
    const tsName = tsSymbolOf(ts, row.key);
    const group = cliGroupOf(tsNamespaceOf(plan, row));
    let command = cliKebab(tsName.name);
    for (let i = 2; usedCommands.has(`${group} ${command}`); i += 1) command = `${cliKebab(tsName.name)}-${i}`;
    usedCommands.add(`${group} ${command}`);
    const first = command === cliKebab(tsName.name);
    const aliases = tsName.aliases?.map((alias) => alias.map((part) => cliKebab(part)));
    out.set(row.key, symbol(command, [group, command], first ? tsName.rule : "collision", first && tsName.pinned, aliases));
  }
  return new Map(context.rows.map((row) => [row.key, out.get(row.key)!] as const));
}

/* ------------------------------------------------------------------------
 * MCP: the server's tool names (`<slug>_<namespace>_<verb>`), and the classic tool names.
 * --------------------------------------------------------------------- */

function mcpLadder(plan: CanonicalPlan, pins: ReadonlyMap<OperationKey, readonly string[]>, context: SpellContext): Map<OperationKey, TargetSymbol> {
  const ts = context.ts;
  if (!ts) throw new Error("spellTarget mcp: the TypeScript names are required");
  const slug = context.mcpSlug;
  if (slug === undefined) throw new Error("spellTarget mcp: the server slug is required");
  const taken = new Set<string>();
  const out = new Map<OperationKey, TargetSymbol>();
  for (const row of context.rows) {
    const pin = pins.get(row.key)?.at(-1);
    if (pin === undefined || !/^[a-z0-9_-]{1,64}$/.test(pin) || taken.has(pin)) continue;
    taken.add(pin);
    out.set(row.key, symbol(pin, [pin], "lockfile", true));
  }
  for (const row of context.rows) {
    if (out.has(row.key)) continue;
    const tsName = tsSymbolOf(ts, row.key);
    // The SDK escapes reserved words (`delete_`); an agent-facing name does not need the escape.
    const verb = tsName.name.replace(/_+$/, "") || tsName.name;
    const base = `${slug}_${toolSnake(tsNamespaceOf(plan, row))}_${toolSnake(verb)}`;
    const tool = takeCut(base, taken, TOOL_MAX);
    const first = tool === base;
    out.set(row.key, symbol(tool, [tool], first ? tsName.rule : "collision", first && tsName.pinned));
  }
  return new Map(context.rows.map((row) => [row.key, out.get(row.key)!] as const));
}

/** A classic tool's name before the collision step: `<namespace>_<verb>`, unsafe characters as `_`, cut to 64. */
export function classicToolBase(namespace: string, verb: string): string {
  return `${namespace}_${verb}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, TOOL_MAX);
}

/** classicToolName per operation, in graph order: `<namespace>_<verb>`, cut to 64, `_2` on a repeat. */
export function classicToolNames(plan: CanonicalPlan, rows: readonly SpellRow[], ts: ReadonlyMap<OperationKey, TargetSymbol>): Map<OperationKey, string> {
  const taken = new Set<string>();
  const out = new Map<OperationKey, string>();
  for (const row of rows) {
    const base = classicToolBase(tsNamespaceOf(plan, row), tsSymbolOf(ts, row.key).name);
    let name = base;
    for (let i = 2; taken.has(name); i += 1) name = `${base.slice(0, 61)}_${i}`;
    taken.add(name);
    out.set(row.key, name);
  }
  return out;
}

/** The MCP server slug: the project's server name, else the title without a trailing " API" (mcpServerIdentity). */
export function mcpSlugOf(title: string, serverName?: string): string {
  return toolSnake(serverName ?? title.replace(/\s+api$/i, ""));
}

/* ------------------------------------------------------------------------
 * Docs: the anchor of the TypeScript name.
 * --------------------------------------------------------------------- */

function docsLadder(plan: CanonicalPlan, pins: ReadonlyMap<OperationKey, readonly string[]>, context: SpellContext): Map<OperationKey, TargetSymbol> {
  const ts = context.ts;
  if (!ts) throw new Error("spellTarget docs: the TypeScript names are required");
  const taken = new Set<string>();
  const out = new Map<OperationKey, TargetSymbol>();
  for (const row of context.rows) {
    const pin = pins.get(row.key)?.at(-1);
    if (pin === undefined || taken.has(pin)) continue;
    taken.add(pin);
    // The pin is the anchor; the path is still the TypeScript call the docs show.
    out.set(row.key, symbol(pin, [tsNamespaceOf(plan, row), tsSymbolOf(ts, row.key).name], "lockfile", true));
  }
  for (const row of context.rows) {
    if (out.has(row.key)) continue;
    const tsName = tsSymbolOf(ts, row.key);
    const ns = tsNamespaceOf(plan, row);
    const base = [...words(ns), ...words(tsName.name)].join("-") || "operation";
    let anchor = base;
    for (let i = 2; taken.has(anchor); i += 1) anchor = `${base}-${i}`;
    taken.add(anchor);
    // The docs name an operation the way the TypeScript SDK reaches it: resource, then method.
    out.set(row.key, symbol(anchor, [ns, tsName.name], anchor === base ? tsName.rule : "collision", anchor === base && tsName.pinned));
  }
  return new Map(context.rows.map((row) => [row.key, out.get(row.key)!] as const));
}

/* ------------------------------------------------------------------------
 * The exported entry points.
 * --------------------------------------------------------------------- */

/**
 * For one target: spell every canonical name, then settle collisions inside
 * each namespace against the profile's runtime names and against pinned names.
 * `pins` holds a pinned symbol path per operation; its last entry is the
 * identifier that wins its slot. Go, the CLI, MCP and docs need `context.ts`.
 */
export function spellTarget(plan: CanonicalPlan, profile: TargetProfile, pins: ReadonlyMap<OperationKey, readonly string[]>, context: SpellContext): Map<OperationKey, TargetSymbol> {
  switch (profile.id) {
    case "ts":
    case "python":
      return memberLadder(plan, profile.id, pins, context.rows);
    case "go":
      return goLadder(plan, pins, context);
    case "cli":
      return cliLadder(plan, pins, context);
    case "mcp":
      return mcpLadder(plan, pins, context);
    case "docs":
      return docsLadder(plan, pins, context);
  }
}

/**
 * Pager entry point names. TypeScript and Python: `paginate` when the namespace
 * has one pageable list, `paginate<Alias>` per list when it has several, a list
 * paged through its request body included (both SDKs emit one that takes the
 * body). Go: `<Method>AutoPaging`. CLI: `--all`. MCP and docs
 * have no pager. A pin wins.
 */
export function spellPagers(operations: readonly OperationContract[], profile: TargetProfile, pins: ReadonlyMap<OperationKey, string>): Map<OperationKey, TargetSymbol> {
  const out = new Map<OperationKey, TargetSymbol>();
  const paged = operations.filter((contract) => contract.page);
  const id = profile.id;
  if (id === "mcp" || id === "docs") return out;
  if (id === "ts" || id === "python") {
    const nsOf = (contract: OperationContract): string => {
      const own = contract.names[id];
      return own ? own.path.slice(0, -1).join(".") : "";
    };
    const counts = new Map<string, number>();
    for (const contract of paged) counts.set(nsOf(contract), (counts.get(nsOf(contract)) ?? 0) + 1);
    for (const contract of paged) {
      const own = contract.names[id];
      if (!own) continue;
      const pin = pins.get(contract.key);
      const name = pin ?? namespacePager(id, own.name, counts.get(nsOf(contract)) === 1);
      out.set(contract.key, symbol(name, [...own.path.slice(0, -1), name], pin ? "lockfile" : own.rule, Boolean(pin)));
    }
    return out;
  }
  for (const contract of paged) {
    const own = contract.names[id];
    if (!own) continue;
    const pin = pins.get(contract.key);
    if (id === "go") {
      const name = pin ?? `${own.name}AutoPaging`;
      out.set(contract.key, symbol(name, [...own.path.slice(0, -1), name], pin ? "lockfile" : own.rule, Boolean(pin)));
    } else {
      out.set(contract.key, symbol(pin ?? "--all", [...own.path, pin ?? "--all"], pin ? "lockfile" : own.rule, Boolean(pin)));
    }
  }
  return out;
}

/**
 * CLI flags the command owns before any parameter is spelled (FlagNames in src/cli-kit/model.ts), and whether the
 * body is a multipart one with a binary part, which the CLI refuses and offers no field flags for.
 */
export interface CommandFlagsOwned {
  readonly pageable: boolean;
  readonly body: boolean;
  readonly write: boolean;
  readonly declaresKey: boolean;
  readonly limitWire?: string;
  readonly binaryBody?: boolean;
  /** The standard tree's flags (cliFieldFlags in src/client/cli-verbs.ts): when present they are the CLI's names. */
  readonly cliFlags?: ReadonlyMap<string, CliFlagChoice>;
}

/** The NameRule a standard-tree flag is recorded as. */
const FLAG_RULE: Record<CliFlagChoice["how"], NameRule> = { own: "path", global: "path", config: "config", renamed: "collision", counter: "collision" };

/**
 * Parameter, keyword, flag and tool property names for one operation on one
 * target, keyed by WireField id. Replaces uniqueParamNames and the per-emitter
 * copies. `scope` "params" spells SDK parameters, "command" spells CLI flags.
 *
 *   ts      path parameters jsIdent, unique against the method's control names; the rest keep the wire name (object keys)
 *   python  path parameters first, then body fields, query, headers, cookies, each unique against the ones before
 *           and the control names; the declared Idempotency-Key header is the runtime's `idempotency_key` and gets none
 *   go      path parameters as locals (`2` on a repeat), the rest exported struct fields
 *   cli     path parameters, query (the page size moves to --page-size on a pageable list), headers (a declared
 *           Idempotency-Key keeps --idempotency-key), cookies, then body fields (none for a binary multipart body);
 *           a collision takes the location, then a counter
 *   mcp     the wire name; a repeat takes `<location>_<name>`
 *   docs    the wire name
 */
export function spellFields(fields: readonly Omit<WireField, "symbols">[], profile: TargetProfile, scope: "params" | "command", owned?: CommandFlagsOwned): Map<string, TargetSymbol> {
  const out = new Map<string, TargetSymbol>();
  const put = (field: Omit<WireField, "symbols">, name: string): void => {
    out.set(field.id, symbol(name, [name], "path", false));
  };
  const fieldsAtLocation = (location: WireField["in"]): Omit<WireField, "symbols">[] => fields.filter((field) => field.in === location);
  const id = scope === "command" ? "cli" : profile.id;
  switch (id) {
    case "ts": {
      const used = new Set<string>(TS_OPERATION_CONTROL_NAMES);
      for (const field of fieldsAtLocation("path")) put(field, takeCounted(jsIdent(field.wire), used));
      // The native TypeScript method takes every other field in one params object, so a wire name two locations
      // share (Spotify's `ids` in the query and the body) takes a counter, body first, as Python does.
      const params = new Set<string>();
      for (const location of ["body", "query", "header", "cookie"] as const) {
        for (const field of fieldsAtLocation(location)) put(field, takeCounted(field.wire, params));
      }
      return out;
    }
    case "python": {
      const used = new Set<string>(PY_OPERATION_CONTROL_NAMES);
      for (const field of fieldsAtLocation("path")) put(field, takeCounted(memberAlias(field.wire, "python"), used));
      for (const location of ["body", "query", "header", "cookie"] as const) {
        for (const field of fieldsAtLocation(location)) {
          // A body passed whole (mode "value") is the `body` keyword, the control name kept for it.
          if (field.id === "body") {
            put(field, "body");
            continue;
          }
          if (location === "header" && field.wire.toLowerCase() === IDEMPOTENCY_HEADER) continue;
          put(field, takeCounted(memberAlias(field.wire, "python"), used));
        }
      }
      return out;
    }
    case "go": {
      const locals = new Set<string>();
      for (const field of fieldsAtLocation("path")) {
        let local = profile.spell(words(field.wire), "param");
        while (locals.has(local)) local = `${local}2`;
        locals.add(local);
        put(field, local);
      }
      const members = new Set<string>();
      for (const field of fields) {
        if (field.in === "path" || field.id === "body") continue;
        put(field, takeCounted(profile.spell(words(field.wire), "field"), members));
      }
      return out;
    }
    case "cli": {
      if (owned?.cliFlags) {
        for (const field of fields) {
          const choice = owned.cliFlags.get(field.id);
          if (choice) out.set(field.id, symbol(choice.flag, [choice.flag], FLAG_RULE[choice.how], choice.how === "config"));
        }
        return out;
      }
      const flags = new Set<string>([
        ...CLI_GLOBAL_FLAGS,
        ...(owned?.pageable ? ["limit", "all"] : []),
        ...(owned?.body ? ["data", "body"] : []),
        ...(owned?.write && !owned.declaresKey ? ["idempotency-key"] : []),
      ]);
      const take = (base: string, location: string): string => {
        let name = cliKebab(base);
        if (flags.has(name)) name = `${location}-${name}`;
        let candidate = name;
        for (let i = 2; flags.has(candidate); i += 1) candidate = `${name}-${i}`;
        flags.add(candidate);
        return candidate;
      };
      for (const field of fieldsAtLocation("path")) put(field, take(field.wire, "path"));
      for (const field of fieldsAtLocation("query")) put(field, owned?.limitWire !== undefined && field.wire === owned.limitWire ? take("page-size", "query") : take(field.wire, "query"));
      for (const field of fieldsAtLocation("header")) {
        if (field.wire.toLowerCase() === IDEMPOTENCY_HEADER) {
          flags.add("idempotency-key");
          put(field, "idempotency-key");
        } else {
          put(field, take(field.wire, "header"));
        }
      }
      for (const field of fieldsAtLocation("cookie")) put(field, take(field.wire, "cookie"));
      if (!owned?.binaryBody) for (const field of fieldsAtLocation("body")) if (field.id !== "body") put(field, take(field.wire, "body"));
      return out;
    }
    case "mcp": {
      const used = new Set<string>();
      const hasBody = fields.some((field) => field.in === "body");
      for (const field of fields) {
        if (field.in === "body") {
          if (field.id === "body") {
            used.add("body");
            put(field, "body");
          }
          continue;
        }
        let name = field.wire;
        if (used.has(name) || (hasBody && name === "body")) {
          name = `${field.in}_${toolSnake(field.wire)}`;
          for (let i = 2; used.has(name); i += 1) name = `${field.in}_${toolSnake(field.wire)}_${i}`;
        }
        used.add(name);
        put(field, name);
      }
      return out;
    }
    case "docs": {
      for (const field of fields) put(field, field.wire);
      return out;
    }
  }
  return out;
}

/** Locations a parameter field sits at, for callers that build WireField ids. */
export function fieldIdOf(location: ParamLocation | "body", wire?: string): string {
  return wire === undefined ? "body" : `${location}:${wire}`;
}

/** The identifier with each `_` word capitalized and the `_` dropped. src/legacy-emit/shared.ts re-exports it as pascalTypeName. */
export function typePascalOf(raw: string): string {
  return jsIdent(raw).replace(/(^|_)([A-Za-z0-9])/g, (_, __, ch: string) => ch.toUpperCase()).replace(/_/g, "") || "Op";
}

/** A component's file-name suffix, which a bundled multi-file spec leaves on its name, is not part of the type name. */
function authoredStem(name: string): string {
  return name.replace(/\.(ya?ml|json)$/i, "");
}

/**
 * The names a component type may not take on TypeScript and Python: the runtime's error, transport and module
 * types, the language's own type names, and the client classes (schemaAliases and pySchemaAliases).
 */
function reservedTypeNames(target: MemberTarget, clientClasses: { readonly sync: string; readonly async: string }): Set<string> {
  return target === "ts"
    ? new Set([...GENERATED_ERROR_TYPES, ...GENERATED_TS_RUNTIME_TYPES, clientClasses.sync, ...TS_MODULE_TYPE_NAMES, ...TS_TYPE_RESERVED])
    : new Set([...GENERATED_ERROR_TYPES, ...GENERATED_PY_RUNTIME_TYPES, clientClasses.sync, clientClasses.async, ...PY_MODULE_TYPE_NAMES, ...PY_TYPE_RESERVED]);
}

/**
 * Type names per target.
 *
 * Components, as schemaAliases and pySchemaAliases name them today: in the
 * code-unit order of their authored names, TypeScript the authored name as an
 * identifier, Python the PascalCase name with a `Type` suffix (pydantic binds a
 * field to its Field() value in the class body, so a field named after its own
 * type would shadow it); a name the runtime owns takes `Schema`, then a counter
 * (`Name2`). Go spells the authored words as an exported identifier.
 *
 * Inline shapes after the components, in id order, named from their title or
 * hint words; a shape that is `sameAs` another takes that one's name. The CLI,
 * MCP and docs emit no types. A pin wins its slot.
 */
export function spellTypes(
  graph: ApiGraph,
  profile: TargetProfile,
  pins: ReadonlyMap<TypeId, string>,
  clientClasses: { readonly sync: string; readonly async: string },
  resourceClasses: Iterable<string> = [],
  operationWords: (key: OperationKey) => readonly string[] | undefined = () => undefined,
): Map<TypeId, TargetSymbol> {
  const out = new Map<TypeId, TargetSymbol>();
  if (profile.id !== "ts" && profile.id !== "python" && profile.id !== "go") return out;
  const used = profile.id === "go"
    ? new Set<string>([clientClasses.sync, "Client", ...(profile.runtimeNames.types ?? [])])
    : reservedTypeNames(profile.id, clientClasses);
  // The resource classes (TypeScript and Python resource classes, Go service types) share the kit's export
  // namespace with the models, so a type never takes a class name (Cloudflare's workers_service and Workers).
  for (const name of resourceClasses) used.add(name);
  const decls = [...graph.types.values()];
  // A pin is one name per sameAs group: shapes that share a name pin it each, so a second member of the group
  // keeps the pin the first one took rather than losing it to the collision step.
  const pinnedBy = new Map<string, TypeId>();
  const pinGroupOf = (decl: TypeDecl): TypeId => decl.sameAs ?? decl.id;
  for (const decl of decls) {
    const pin = pins.get(decl.id);
    if (pin === undefined) continue;
    const holder = pinnedBy.get(pin);
    if (holder !== undefined ? holder !== pinGroupOf(decl) : used.has(pin)) continue;
    used.add(pin);
    pinnedBy.set(pin, pinGroupOf(decl));
    out.set(decl.id, symbol(pin, [pin], "lockfile", true));
  }
  const spelled = (decl: TypeDecl): string => {
    const authored = decl.origin === "component" ? decl.hint.authored : undefined;
    if (authored !== undefined && profile.id === "ts") return jsIdent(authoredStem(authored));
    if (authored !== undefined && profile.id === "python") return `${typePascalOf(authoredStem(authored))}Type`;
    const raw = authored ?? decl.doc?.title;
    // An untitled inline shape is named by where it sits (its breadcrumb id): the owner, the role, then the steps.
    // Hint words carry the authored property and parameter spellings ("api-overview", "service_ids[]"); split them
    // again so every target gets an identifier from the same words.
    const list = raw !== undefined ? words(authoredStem(raw))
      : breadcrumbWords(decl, operationWords) ?? [...decl.hint.words.flatMap((word) => words(word)), decl.hint.role ?? "type"];
    return spellList(list);
  };
  const spellList = (list: readonly string[]): string => {
    const base = profile.id === "go" ? profile.spell(list, "type") : pascal(list) || "Type";
    const safe = /^[A-Za-z_]/.test(base) ? base : `T${base}`;
    return profile.id === "python" ? `${safe}Type` : safe;
  };
  // A titled inline shape whose title is taken is named by where it sits before it takes a counter.
  const byPlace = (decl: TypeDecl): string | undefined => {
    if (decl.origin !== "inline" || decl.doc?.title === undefined) return undefined;
    const list = breadcrumbWords(decl, operationWords);
    return list ? spellList(list) : undefined;
  };
  // Components first, in the code-unit order of their authored names like schemaAliases; inline shapes after, in id order.
  const byCodeUnits = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
  const components = decls.filter((decl) => decl.origin === "component").sort((left, right) => byCodeUnits(left.hint.authored ?? left.id, right.hint.authored ?? right.id));
  const inline = decls.filter((decl) => decl.origin === "inline").sort((left, right) => byCodeUnits(left.id, right.id));
  for (const decl of [...components, ...inline]) {
    if (out.has(decl.id)) continue;
    // A member of a sameAs group shares its representative's name, unless it is named by where it sits: then it
    // keeps a name of its own (declared as an alias of the representative), so adding an operation whose shape
    // sorts first never renames it.
    const ownPlace = decl.origin === "inline" && decl.doc?.title === undefined && breadcrumbWords(decl, operationWords) !== undefined;
    if (decl.sameAs && out.has(decl.sameAs) && !ownPlace) {
      const shared = out.get(decl.sameAs)!;
      out.set(decl.id, symbol(shared.name, shared.path, shared.rule, false));
      continue;
    }
    let base = spelled(decl);
    if (used.has(base)) {
      const place = byPlace(decl);
      base = place !== undefined && !used.has(place) ? place : `${base}Schema`;
    }
    const name = takeCountedPlain(base, used);
    out.set(decl.id, symbol(name, [name], name === spelled(decl) ? "path" : "collision", false));
  }
  return out;
}

/** The inverse of breadcrumbName (src/graph/schema.ts). */
function unbreadcrumb(name: string): string {
  return name.replaceAll("~2", ".").replaceAll("~1", "/").replaceAll("~0", "~");
}

/**
 * The words an inline decl's breadcrumb id names it by (design-pr3 3.2), the same for every target:
 *   owner   an operation: its resource path and verb (`payments list`); a component, response, parameter or
 *           event: its name
 *   first   body -> body; res.2xx -> response; res.<other> -> error <status>; param.<in>.<name> -> <name>;
 *           header.<status>.<name> -> <name> header; event -> event
 *   later   p.<name> -> <name>; items -> item; values -> value; prefix.<n> -> item <n>; oneOf.<n> and
 *           anyOf.<n> -> variant <n>; allOf -> nothing
 * So `i:GET /payments/res.200/p.data/items` is PaymentsListResponseDataItem, and adding an operation never
 * renames a shape that was already there. Undefined when the id does not parse (the hint words name it then).
 */
function breadcrumbWords(decl: TypeDecl, operationWords: (key: OperationKey) => readonly string[] | undefined): string[] | undefined {
  if (decl.origin !== "inline" || !decl.id.startsWith("i:")) return undefined;
  const rest = decl.id.slice(2);
  let ownerWords: readonly string[] | undefined;
  let steps: string;
  const owner = decl.hint.owner;
  const operationOwned = owner !== undefined && rest.startsWith(`${owner}/`);
  if (operationOwned) {
    ownerWords = operationWords(owner);
    steps = rest.slice(owner.length + 1);
  } else {
    const named = /^[crpe]:([^/]*)\/([\s\S]*)$/.exec(rest);
    if (!named) return undefined;
    ownerWords = words(authoredStem(unbreadcrumb(named[1]!)));
    steps = named[2]!;
  }
  if (!ownerWords?.length) return undefined;
  const out: string[] = [...ownerWords];
  let first = true;
  for (const step of steps.split("/")) {
    const dot = step.indexOf(".");
    const head = dot < 0 ? step : step.slice(0, dot);
    const tail = dot < 0 ? "" : step.slice(dot + 1);
    let match: RegExpExecArray | null;
    if (first) {
      first = false;
      const site = /^body(?:@|$)/.test(step) ? ["body"]
        : (match = /^res\.([^@]+)/.exec(step)) ? (match[1]!.startsWith("2") ? ["response"] : ["error", match[1]!.toLowerCase()])
        : /^res(?:@|$)/.test(step) ? ["response"]
        : (match = /^param\.[^.]*\.([\s\S]*)$/.exec(step)) ? words(unbreadcrumb(match[1]!))
        : (match = /^header\.[^.]*\.([\s\S]*)$/.exec(step)) ? [...words(unbreadcrumb(match[1]!)), "header"]
        : step === "event" ? ["event"]
        : undefined;
      if (site) {
        out.push(...site);
        continue;
      }
      // An operation's shapes start at a site; a component's start with a property or structural step.
      if (operationOwned) return undefined;
    }
    if (head === "p") out.push(...words(unbreadcrumb(tail)));
    else if (step === "items") out.push("item");
    else if (step === "values") out.push("value");
    else if (head === "prefix") out.push("item", tail);
    else if (head === "oneOf" || head === "anyOf") out.push("variant", tail);
    else if (step === "allOf") continue;
    else return undefined;
  }
  return out;
}

/** schemaAliases' counter: `Name2`, `Name3` (no underscore, unlike a member). */
function takeCountedPlain(base: string, used: Set<string>): string {
  let ident = base;
  for (let n = 2; used.has(ident); n += 1) ident = `${base}${n}`;
  used.add(ident);
  return ident;
}

/** Targets in the order spellTarget must run: TypeScript first, the targets that spell from it after. */
export const SPELL_ORDER: readonly TargetId[] = Object.freeze(["ts", "python", "go", "cli", "mcp", "docs"] as const);
