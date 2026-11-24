/**
 * Names only the legacy emitters read, which the ClientModel has no slot for
 * (design-pr3 cut C9). Each is a pure projection of the model, decided here
 * so no file outside src/client spells an identifier from an operation id or
 * a resource name:
 *
 *   rawMethodIds       methodIds (src/legacy-emit/plan.ts): the raw client
 *                      method per operation, `client.listWidgets` and
 *                      `client.raw.list_widgets`
 *   rawPagerIds        pagerMethodId and its per-ids-map memo: the raw
 *                      `paginate*` and `listAll*` pagers beside them
 *   resourceClassNames surfaceResourceClassNames: the class each flat
 *                      namespace is emitted under
 *   rawPathParamNames  uniqueParamNames on the raw methods' path parameters
 *   operationIdIdent   an operation id as an identifier, for the raw methods
 *                      and the `lockstep adapt` files that call a vendor SDK
 *
 * TEMPORARY, like the ladders in collisions.ts: deleted with the legacy
 * emitters (PR 6 and PR 7), which are the only readers.
 */
import { jsIdent, pyIdent } from "../../ident.js";
import type { OperationKey } from "../../match/key.js";
import type { ClientModel } from "../model.js";
import {
  GENERATED_ERROR_TYPES,
  GENERATED_PY_RUNTIME_TYPES,
  GENERATED_TS_RUNTIME_TYPES,
  JS_CLIENT_MEMBERS,
  PY_CLIENT_MEMBERS,
  PY_OPERATION_CONTROL_NAMES,
  RESOURCE_CLASS_MODULE_NAMES,
  TS_OPERATION_CONTROL_NAMES,
} from "../targets/registry.js";
import { goLegacyExported, snakeOfCamel, takeCounted, typePascalOf, type MemberTarget } from "./collisions.js";

/** The flat namespace of an operation on one SDK target. */
function namespaceIn(model: ClientModel, key: OperationKey, target: MemberTarget): string {
  const symbol = model.operations.get(key)?.names[target];
  if (!symbol) throw new Error(`legacy names: ${key} has no ${target} symbol`);
  return symbol.namespace ?? symbol.path[0] ?? "";
}

/**
 * methodIds: the operationId as an identifier, unique against the client's own
 * members and every namespace accessor, in model order (`_2` on a repeat). The
 * accessors are the flat namespace fields and, for a nested name, the client's
 * field for the root of its chain (`client.cripc` holds `cripc.certificate`, so
 * the operation id `cripc` steps to `cripc_2`).
 * `sanitize: false` keeps the authored id as written (generate's sanitizeIds
 * option, which the demo and a few tests turn off).
 */
/**
 * An operation id spelled as an identifier on one target: the raw method rule
 * (`list-widgets` is `listWidgets` in TypeScript, `list_widgets` in Python).
 * `tail` reads only the part after the last `:` and lifts `_x` to `X`, the
 * spelling vendor SDKs use for namespaced ids (`files:upload_session` is
 * `uploadSession`); the adapter tries it as an alternative method name.
 */
export function operationIdIdent(id: string, target: MemberTarget | "tail"): string {
  if (target === "tail") {
    const tail = id.includes(":") ? (id.split(":").at(-1) ?? id) : id;
    return tail.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  }
  return target === "ts" ? jsIdent(id) : pyIdent(id);
}

export function rawMethodIds(model: ClientModel, target: MemberTarget, sanitize = true): Map<OperationKey, string> {
  const used = new Set<string>(target === "ts" ? JS_CLIENT_MEMBERS : PY_CLIENT_MEMBERS);
  for (const key of model.operations.keys()) {
    used.add(namespaceIn(model, key, target));
    const path = model.operations.get(key)!.names[target]!.path;
    if (path.length > 2 && path[0]) used.add(path[0]);
  }
  const out = new Map<OperationKey, string>();
  for (const [key, contract] of model.operations) {
    const id = contract.operationId ?? key;
    out.set(key, takeCounted(!sanitize ? id : operationIdIdent(id, target), used));
  }
  return out;
}

export interface RawPagers { readonly primary: string; readonly deprecated: string }

/** pagerMethodId's candidate: `paginate`/`listAll` in place of a leading `list`, else before the method. */
function pagerCandidate(base: string, target: MemberTarget, kind: keyof RawPagers): string {
  if (target === "ts") {
    const prefix = kind === "primary" ? "paginate" : "listAll";
    return base.startsWith("list") ? `${prefix}${base.slice(4)}` : `${prefix}${base[0]?.toUpperCase() ?? ""}${base.slice(1)}`;
  }
  const prefix = kind === "primary" ? "paginate" : "list_all";
  const snake = snakeOfCamel(base);
  if (snake.startsWith("list_")) return `${prefix}_${snake.slice(5)}`;
  if (snake.startsWith("list") && snake.length > 4) return `${prefix}_${snake.slice(4)}`;
  return `${prefix}_${snake}`;
}

/**
 * pagerMethodId over every operation the SDKs page: the primary pager, then
 * the deprecated one, unique against every raw method id and every pager taken
 * before it, the same name for the same base. Only paged operations get one.
 */
export function rawPagerIds(model: ClientModel, target: MemberTarget, ids: ReadonlyMap<OperationKey, string> = rawMethodIds(model, target)): Map<OperationKey, RawPagers> {
  const used = new Set<string>(ids.values());
  const assigned = new Map<string, string>();
  const claimPager = (base: string, kind: keyof RawPagers): string => {
    const memo = `${kind}\0${base}`;
    const known = assigned.get(memo);
    if (known) return known;
    const name = takeCounted(pagerCandidate(base, target, kind), used);
    assigned.set(memo, name);
    return name;
  };
  const out = new Map<OperationKey, RawPagers>();
  for (const [key, contract] of model.operations) {
    if (!contract.page) continue;
    const base = ids.get(key)!;
    out.set(key, Object.freeze({ primary: claimPager(base, "primary"), deprecated: claimPager(base, "deprecated") }));
  }
  return out;
}

export interface ResourceClassNames { readonly sync: string; readonly async?: string }

/**
 * surfaceResourceClassNames: `<Pascal>Resource` per flat namespace, in the
 * order given, unique against the component type names, the runtime's types
 * and the client classes; Python adds `Async<Name>` beside each.
 */
export function resourceClassNames(model: ClientModel, target: MemberTarget, namespaces: readonly string[]): Map<string, ResourceClassNames> {
  const used = new Set<string>([
    ...[...model.types.values()].flatMap((type) => (type.id.startsWith("c:") && type.names[target] ? [type.names[target]!.name] : [])),
    ...GENERATED_ERROR_TYPES,
    ...(target === "ts" ? GENERATED_TS_RUNTIME_TYPES : GENERATED_PY_RUNTIME_TYPES),
    ...RESOURCE_CLASS_MODULE_NAMES,
    model.identity.clientClass.ts,
    model.identity.clientClass.pythonAsync,
  ]);
  const out = new Map<string, ResourceClassNames>();
  for (const name of namespaces) {
    const base = `${typePascalOf(name)}Resource`;
    const sync = takeCounted(target === "python" ? pyIdent(base) : jsIdent(base), used);
    const asyncName = target === "python" ? takeCounted(`Async${sync}`, used) : undefined;
    out.set(name, Object.freeze({ sync, ...(asyncName ? { async: asyncName } : {}) }));
  }
  return out;
}

/**
 * uniqueParamNames over an operation's path parameters in declared order, as the
 * raw SDK methods name them: the identifier of the wire name (`orgId` stays
 * `orgId` in Python here, the semantic method says `org_id`), unique against
 * the method's control names. The semantic names are the contract's.
 */
export function rawPathParamNames(wires: readonly string[], target: MemberTarget, sanitize = true): string[] {
  const used = new Set<string>(target === "ts" ? TS_OPERATION_CONTROL_NAMES : PY_OPERATION_CONTROL_NAMES);
  return wires.map((wire) => takeCounted(!sanitize ? wire : target === "ts" ? jsIdent(wire) : pyIdent(wire), used));
}

/**
 * The stem the Go module names an operation's own types from (`ListOrders` gives ListOrdersParams,
 * ListOrdersBody, ListOrdersItem): the operation id as a Go exported name, decided here with the other
 * names, so no emitter cases an operation id itself.
 */
export function goTypeStem(model: ClientModel, key: OperationKey): string {
  const contract = model.operations.get(key);
  if (!contract) throw new Error(`goTypeStem: ${key} is not an operation of the model`);
  return goLegacyExported(contract.operationId ?? key, "Operation");
}
