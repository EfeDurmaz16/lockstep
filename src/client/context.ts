/**
 * Context parameters (design-pr7 4.2, PLAN section 9): a required input that many operations of an API take with
 * the same value for one user, such as GitHub's `owner` and `repo` or Adyen's `merchantAccount`. The CLI lets a
 * user set it once (flag, environment, project file, profile) instead of typing it on every call.
 *
 * Decided here, from the model's operations only, and nowhere else. A field counts when it is required, is not
 * the operation's own identity or a paging or idempotency input, and resolves to a string or integer scalar. Two
 * fields are the same input when they have the same name and, for a path input, the route names them after the
 * same collection word (`/repos/{owner}` and `/agents/repos/{owner}` are one owner; Hetzner's `/servers/{id}` and
 * `/volumes/{id}` are two different ids). A name becomes a context parameter when at least `minShare` of all
 * operations take it (default 0.25, PLAN section 9) across at least two root resources (a field only one
 * resource takes, such as a user's `email`, is that resource's data, not a scope), or when lockstep.yaml
 * `cli.context.add` names it; `cli.context.remove` drops one.
 *
 * Pure: no file read, no environment.
 */
import type { GraphIndex, Scalar, Use } from "../graph/types.js";
import { isTypeRef } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import type { KitIdentity, OperationContract, WireField } from "./model.js";
import { RESERVED_FLAGS } from "./cli-verbs.js";
import { PROFILES } from "./targets/registry.js";
import { screaming, words } from "./names/words.js";

export interface ContextParam {
  /** Canonical kebab name: "owner", "merchant-account". */
  readonly name: string;
  /** "--owner", spelled by PROFILES.cli. */
  readonly flag: string;
  /** "<PREFIX>_OWNER", built from KitIdentity.envPrefix. */
  readonly env: string;
  readonly scalar: Scalar;
  /** Share of operations that take it. */
  readonly share: number;
  /** Which field of each operation it fills (a WireField.id). */
  readonly fields: ReadonlyMap<OperationKey, string>;
  readonly source: "inferred" | "config";
  readonly doc?: string;
}

/** lockstep.yaml `cli.context`. Names are the canonical kebab names ("merchant-account"). */
export interface ContextConfig { add?: readonly string[]; remove?: readonly string[]; minShare?: number }

/** PLAN section 9: a name most of an API's operations take. A quarter is the floor. */
export const DEFAULT_CONTEXT_MIN_SHARE = 0.25;
/** A context is a scope several parts of an API share: the operations that take it sit under at least this many root resources. */
export const CONTEXT_MIN_RESOURCES = 2;

/**
 * Where a route names a path input: the collection word before it and how many path inputs sit between
 * ("repos#0" for owner in /repos/{owner}, "repos#1" for repo in /repos/{owner}/{repo}).
 */
function pathAnchor(route: string, wire: string): string {
  const segments = route.split("/");
  let params = 0;
  for (let at = segments.indexOf(`{${wire}}`) - 1; at >= 0; at -= 1) {
    const segment = segments[at]!;
    if (/^\{[^}]*\}$/.test(segment)) params += 1;
    else if (segment !== "") return `${segment}#${params}`;
  }
  return `#${params}`;
}

/** Roles of inputs that are never a context: the operation's own target, and the paging and idempotency controls. */
const NOT_CONTEXT_ROLES: ReadonlySet<NonNullable<WireField["role"]>> = new Set(["identity", "page-size", "cursor", "page", "offset", "idempotency-key"]);

/** The canonical kebab name of a wire name, the way the CLI profile spells a flag. */
export function contextNameOf(wire: string): string {
  return PROFILES.cli.spell(words(wire), "flag");
}

/** The scalar a use names, following aliases; undefined for anything that is not a plain string or integer. */
function contextScalar(use: Use, index: GraphIndex | undefined): Scalar | undefined {
  let scalar: Scalar | undefined;
  if (!isTypeRef(use)) scalar = use.scalar;
  else if (index) {
    const resolved = index.resolve(use);
    scalar = resolved.scalar ?? (resolved.decl?.shape.kind === "scalar" ? resolved.decl.shape.scalar : undefined);
  }
  if (!scalar) return undefined;
  return scalar.kind === "string" || scalar.kind === "integer" ? scalar : undefined;
}

interface Candidate {
  name: string;
  scalar?: Scalar;
  doc?: string;
  /** Operations whose field counts toward the share (required, scalar). */
  counted: Map<OperationKey, string>;
  /** The root resources of the counted operations. */
  roots: Set<string>;
  /** Every operation that has a field of this name, required or not (what an added name fills). */
  any: Map<OperationKey, string>;
}

/**
 * The context parameters of a model's operations, most shared first. `index` resolves a field typed by a
 * reference; without it only fields typed inline count.
 */
export function contextParams(
  operations: ReadonlyMap<OperationKey, OperationContract>,
  identity: KitIdentity,
  config: ContextConfig = {},
  index?: GraphIndex,
): readonly ContextParam[] {
  const total = operations.size;
  if (total === 0) return [];
  const minShare = config.minShare ?? DEFAULT_CONTEXT_MIN_SHARE;
  const removed = new Set((config.remove ?? []).map(contextNameOf));
  const added = new Set((config.add ?? []).map(contextNameOf));
  // Names a context may not take: the flags the CLI owns (src/client/cli-verbs.ts), and env names the identity uses.
  const reservedFlags = RESERVED_FLAGS;
  const reservedEnv = new Set<string>([identity.credentialEnv, identity.baseUrlEnv, identity.cliEnv.profile, identity.cliEnv.configDir, identity.cliEnv.debug, ...Object.values(identity.extraCredentialEnv)]);
  const envOf = (name: string): string => `${identity.envPrefix}_${screaming(words(name))}`;

  // Keyed by name, and for a path input by where the route names it too.
  const candidates = new Map<string, Candidate>();
  for (const contract of operations.values()) {
    const seen = new Set<string>();
    for (const field of contract.fields) {
      if (field.id === "body" || (field.role && NOT_CONTEXT_ROLES.has(field.role))) continue;
      const name = contextNameOf(field.wire);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const key = field.in === "path" ? `${name}@${pathAnchor(contract.route.path, field.wire)}` : name;
      let candidate = candidates.get(key);
      if (!candidate) {
        candidate = { name, counted: new Map(), roots: new Set(), any: new Map() };
        candidates.set(key, candidate);
      }
      candidate.any.set(contract.key, field.id);
      const scalar = contextScalar(field.type, index);
      if (!scalar) continue;
      candidate.scalar ??= scalar;
      candidate.doc ??= field.doc;
      if (field.required) {
        candidate.counted.set(contract.key, field.id);
        candidate.roots.add(contract.resource[0] ?? "");
      }
    }
  }

  // One parameter per name: the input that the most operations share; an added name fills every field of that name.
  const best = new Map<string, Candidate>();
  for (const candidate of candidates.values()) {
    const held = best.get(candidate.name);
    if (!held || candidate.counted.size > held.counted.size) best.set(candidate.name, candidate);
  }
  const out: ContextParam[] = [];
  for (const candidate of best.values()) {
    const { name } = candidate;
    if (removed.has(name) || reservedFlags.has(name) || reservedEnv.has(envOf(name)) || !candidate.scalar) continue;
    const share = candidate.counted.size / total;
    const fromConfig = added.has(name);
    if (!fromConfig && (share < minShare || candidate.roots.size < CONTEXT_MIN_RESOURCES)) continue;
    const every = fromConfig ? new Map([...candidates.values()].filter((other) => other.name === name).flatMap((other) => [...other.any])) : undefined;
    out.push({
      name,
      flag: `--${name}`,
      env: envOf(name),
      scalar: candidate.scalar,
      share,
      fields: every ?? candidate.counted,
      source: fromConfig ? "config" : "inferred",
      ...(candidate.doc ? { doc: candidate.doc } : {}),
    });
  }
  return out.sort((left, right) => right.share - left.share || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}
