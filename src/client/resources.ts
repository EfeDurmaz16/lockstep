/**
 * The resource tree (design-pr3 3.10): one node per namespace of the canonical
 * plan, with the accessor each target spells for it and the classes it is
 * emitted under. The plan already holds the nesting decision (the default, a
 * `names.nesting` setting, or the RPC flat fallback) and every override, so
 * the tree only renders it.
 *
 * Per target. A target that nests (capabilities.nestedResources) reaches a
 * node through one accessor per segment: `client.inboxes.threads`. A target
 * that does not spells the whole chain as one namespace joined by its joiner:
 * `inboxes_threads` for MCP, `InboxesThreads` for Go, `inboxes threads` for
 * the CLI (each segment its own argument).
 *
 * The flat overlay. When nesting is the default, a nested chain whose flat
 * spelling was a resource of its own (`terminalReaders` for
 * `terminal.readers`) keeps that spelling as a deprecated accessor on the
 * nesting targets, so code written against the flat kit still resolves.
 * Per-operation aliases (`inboxes.listThreads`) are the operation's, not the
 * node's, and are spelled with the operation.
 */
import type { OperationKey } from "../match/key.js";
import type { PartialSymbols, ResourceClasses, ResourceNode, TargetSymbol } from "./model.js";
import { flatIdent, type CanonicalPlan, type NameNode, type NameRule } from "./names/solve.js";
import { goExported, pascal, words } from "./names/words.js";
import { JS_CLIENT_MEMBERS, PY_CLIENT_MEMBERS, TARGETS, type PROFILES, type TargetId, type TargetProfile } from "./targets/registry.js";
import { clearOfMembers } from "./names/collisions.js";

/** Rules a person wrote down: a node they named is pinned. */
const PINNED_RULES: ReadonlySet<NameRule> = new Set(["lockfile", "config", "config.legacy", "extension"]);

function chainWords(path: readonly string[]): string[] {
  return path.flatMap((segment) => words(segment));
}

/**
 * A class name that would start with a digit (DigitalOcean's `1-clicks`) takes an `X` first, in every pack the way
 * goExported spells Go's service: `X1ClicksResource`, `AsyncX1ClicksResource`, `X1ClicksService`.
 */
function classesOf(path: readonly string[]): ResourceClasses {
  const spelled = pascal(chainWords(path));
  const base = /^[0-9]/.test(spelled) ? `X${spelled}` : spelled;
  return Object.freeze({ ts: `${base}Resource`, python: `${base}Resource`, pythonAsync: `Async${base}Resource`, go: `${goExported(chainWords(path))}Service` });
}

function accessorOf(profile: TargetProfile, path: readonly string[], rule: NameRule, aliases: readonly (readonly string[])[]): TargetSymbol {
  const pinned = PINNED_RULES.has(rule);
  if (profile.capabilities.nestedResources) {
    const spelled = path.map((segment) => profile.spell(words(segment), "accessor"));
    // A top-level accessor is a member of the client class: it keeps clear of the runtime client's own members the
    // way the operations' paths do (namespaceOf), so the node and its operations agree (`constants_2`).
    const members = profile.id === "ts" ? JS_CLIENT_MEMBERS : profile.id === "python" ? PY_CLIENT_MEMBERS : undefined;
    if (members && spelled.length) spelled[0] = clearOfMembers(spelled[0]!, members);
    return Object.freeze({
      name: spelled.at(-1)!,
      path: Object.freeze(spelled),
      rule,
      pinned,
      ...(aliases.length ? { aliases: Object.freeze(aliases.map((alias) => Object.freeze(alias.map((segment) => profile.spell(words(segment), "accessor"))))) } : {}),
    });
  }
  const segments = path.map((segment) => profile.spell(words(segment), "namespace"));
  const name = segments.join(profile.joiner);
  // A space-joined name is several command-line arguments; every other joined name is one identifier.
  return Object.freeze({ name, path: Object.freeze(profile.joiner === " " ? segments : [name]), rule, pinned });
}

/** Every node of a resource tree: the root first, then depth first with parents before their children, the order the plan built them. */
export function resourceNodes(root: ResourceNode): ResourceNode[] {
  const out: ResourceNode[] = [];
  const pending: ResourceNode[] = [root];
  while (pending.length) {
    const node = pending.shift()!;
    out.push(node);
    pending.unshift(...node.children);
  }
  return out;
}

/** The flat accessors that a nested chain replaced, keyed by the flat identifier of the node that now holds all their operations. */
function flatOverlay(plan: CanonicalPlan, byId: ReadonlyMap<string, NameNode>, topLevel: ReadonlySet<string>): Map<string, string[][]> {
  if (plan.style.nesting !== "nested") return new Map();
  const holders = new Map<string, Set<string>>();
  for (const name of plan.names.values()) {
    if (!name.flat) continue;
    const at = holders.get(name.flat.resource) ?? new Set<string>();
    at.add(flatIdent(name.resourcePath));
    holders.set(name.flat.resource, at);
  }
  const out = new Map<string, string[][]>();
  for (const [flat, ids] of holders) {
    if (ids.size !== 1 || topLevel.has(flat)) continue;
    const id = [...ids][0]!;
    // A one-segment node is reached by that segment already; only a chain gains a flat accessor.
    if ((byId.get(id)?.path.length ?? 0) < 2) continue;
    out.set(id, [...(out.get(id) ?? []), [flat]]);
  }
  return out;
}

export function resourceTree(plan: CanonicalPlan, profiles: typeof PROFILES): ResourceNode {
  const byNode = new Map<string, OperationKey[]>();
  const ruleOf = new Map<string, NameRule>();
  const root: OperationKey[] = [];
  for (const name of plan.names.values()) {
    if (!name.resourcePath.length) {
      root.push(name.key);
      continue;
    }
    const id = flatIdent(name.resourcePath);
    byNode.set(id, [...(byNode.get(id) ?? []), name.key]);
    // A namespace takes the rule of the first operation that reaches it.
    for (let depth = 1; depth <= name.resourcePath.length; depth += 1) {
      const prefix = flatIdent(name.resourcePath.slice(0, depth));
      if (!ruleOf.has(prefix)) ruleOf.set(prefix, name.rules.resource);
    }
  }
  const nodes = [...plan.nodes.values()];
  const byId = new Map(nodes.map((node) => [node.resource, node]));
  const topLevel = new Set(nodes.filter((node) => node.path.length === 1).map((node) => node.path[0]!));
  const overlay = flatOverlay(plan, byId, topLevel);

  const build = (node: NameNode): ResourceNode => {
    const rule = ruleOf.get(node.resource) ?? "path";
    const aliases = overlay.get(node.resource) ?? [];
    const symbols: Partial<Record<TargetId, TargetSymbol>> = {};
    for (const target of TARGETS) symbols[target] = accessorOf(profiles[target], node.path, rule, aliases);
    const children = node.children.map((id) => byId.get(id)).filter((child): child is NameNode => child !== undefined);
    return Object.freeze({
      path: Object.freeze([...node.path]),
      segment: node.segment,
      symbols: Object.freeze(symbols) as PartialSymbols,
      classes: classesOf(node.path),
      operations: Object.freeze([...(byNode.get(node.resource) ?? [])]),
      children: Object.freeze(children.map(build)),
    });
  };
  return Object.freeze({
    path: Object.freeze([]),
    segment: "",
    symbols: Object.freeze({}),
    // The root is the client itself; planClient names it from KitIdentity.clientClass.
    classes: Object.freeze({ ts: "", python: "", pythonAsync: "", go: "" }),
    operations: Object.freeze(root),
    children: Object.freeze(nodes.filter((node) => node.path.length === 1).map(build)),
  });
}
