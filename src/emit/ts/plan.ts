/**
 * The TypeScript method plan: for every operation the target keeps, how its
 * method is shaped. Computed once per EmitContext and read by the resource,
 * client, test, api.md and binding code, so the five agree.
 *
 * Signature: path values positional (URL order), then one params object
 * holding the query, header, cookie and body fields (kernel slot `params`,
 * A1), then the runtime's RequestOptions. Names come from the model
 * (WireField.symbols.ts, TargetSymbol); the params type name is the one
 * derived name (4.7) and goes through the kit's export scope.
 */
import type { OperationContract, ResourceNode, WireField } from "../../client/model.js";
import { Scope } from "../../codegen/scope.js";
import type { OperationKey } from "../../match/key.js";
import type { OperationDescriptorData } from "../descriptor.js";
import type { EmitContext } from "../pack.js";
import { descriptorConstName } from "../descriptor.js";
import { CLIENT_MODULE, isIdentifier, paramsTypeName, resourceModule } from "./layout.js";

export type RuntimeEntry = "call" | "list" | "stream" | "callOrStream";

export interface MethodPlan {
  readonly contract: OperationContract;
  readonly descriptor: OperationDescriptorData;
  /** The node whose class declares the method. */
  readonly node: ResourceNode;
  /** The module that declares it (the client module for the root). */
  readonly module: string;
  readonly name: string;
  /** The chain the kit exposes: accessor names, then the method. */
  readonly path: readonly string[];
  readonly pathFields: readonly WireField[];
  /** The params object's fields, query, header, cookie and body, in contract order. */
  readonly paramFields: readonly WireField[];
  /** body mode "value": the field that holds the whole body. */
  readonly valueBody?: WireField;
  readonly params?: { readonly name: string; readonly required: boolean };
  readonly entry: RuntimeEntry;
  readonly constName: string;
  /** The planned pager entry point beside the method (PageStrategy.symbols.ts). */
  readonly pager?: { readonly node: ResourceNode; readonly name: string; readonly path: readonly string[] };
  /** Deprecated aliases (TargetSymbol.aliases): where each is declared and its name. */
  readonly aliases: readonly { readonly node: ResourceNode; readonly name: string; readonly path: readonly string[] }[];
}

export interface KitPlan {
  readonly methods: readonly MethodPlan[];
  readonly byKey: ReadonlyMap<OperationKey, MethodPlan>;
  /** Accessor chain of each node ([] for the root). */
  readonly chains: ReadonlyMap<ResourceNode, readonly string[]>;
  readonly nodes: readonly ResourceNode[];
  /** The kit's exported names (models, params types, resource and client classes): one namespace, re-exported by sdk/index.ts. */
  readonly exports: Scope;
  moduleOf(node: ResourceNode): string;
}

/** A model name the TypeScript kit cannot declare as written. The emitter never repairs a name (decision 0.3). */
export class InvalidTsName extends Error {
  readonly identifier: string;
  constructor(identifier: string, what: string) {
    super(`ts pack: the model names ${what} "${identifier}", which is not a TypeScript identifier`);
    this.name = "InvalidTsName";
    this.identifier = identifier;
  }
}

function identifier(name: string, what: string): string {
  if (!isIdentifier(name)) throw new InvalidTsName(name, what);
  return name;
}

function entryOf(contract: OperationContract): RuntimeEntry {
  if (contract.page) return "list";
  if (contract.response.kind === "sse") return "stream";
  if (contract.response.kind === "jsonOrSse") return "callOrStream";
  return "call";
}

const plans = new WeakMap<EmitContext, KitPlan>();

/** The plan of `ctx`, built once. Throws CodegenCollision when two exported names are the same. */
export function kitPlan(ctx: EmitContext): KitPlan {
  const known = plans.get(ctx);
  if (known) return known;
  const plan = buildPlan(ctx);
  plans.set(ctx, plan);
  return plan;
}

function buildPlan(ctx: EmitContext): KitPlan {
  const root = ctx.model.resources;
  const chains = new Map<ResourceNode, readonly string[]>();
  const nodes: ResourceNode[] = [];
  const byChain = new Map<string, ResourceNode>();
  const walk = (node: ResourceNode, chain: readonly string[]): void => {
    chains.set(node, chain);
    nodes.push(node);
    byChain.set(chain.join("."), node);
    for (const child of node.children) {
      const accessor = child.symbols.ts?.name;
      if (!accessor) continue;
      walk(child, [...chain, accessor]);
    }
  };
  walk(root, []);
  const moduleOf = (node: ResourceNode): string => (node === root ? CLIENT_MODULE : resourceModule(node.path));
  const placeAt = (path: readonly string[], what: string): ResourceNode => {
    const node = byChain.get(path.slice(0, -1).join("."));
    if (!node) throw new Error(`ts pack: ${what} ${path.join(".")} has no resource node at ${path.slice(0, -1).join(".") || "the client"}`);
    return node;
  };

  // One namespace for every exported name of the kit: a clash is a CodegenCollision, never a suffix.
  const exports = new Scope("the TypeScript kit's exports");
  const declaredTypes = new Set<string>();
  for (const [module, types] of ctx.types.modules) {
    for (const type of types) {
      if (declaredTypes.has(type.name)) continue;
      declaredTypes.add(type.name);
      exports.declare(identifier(type.name, `type ${type.id}`), module, "type", `type ${type.id}`);
    }
  }
  exports.declare(identifier(root.classes.ts, "the client class"), CLIENT_MODULE, "value", "the client class");
  for (const node of nodes) {
    if (node === root) continue;
    const label = `resource ${node.path.join(".")}`;
    exports.declare(identifier(node.classes.ts, label), moduleOf(node), "value", label);
    identifier(node.symbols.ts!.name, `the accessor of ${label}`);
  }

  const methods: MethodPlan[] = [];
  for (const node of nodes) {
    for (const key of node.operations) {
      const contract = ctx.model.operations.get(key);
      const names = contract?.names.ts;
      const descriptor = ctx.descriptors.get(key);
      // Omitted on this target by the ledger.
      if (!contract || !names || !descriptor) continue;
      identifier(names.name, `the method of ${key}`);
      for (const alias of names.aliases ?? []) identifier(alias.at(-1)!, `an alias of ${key}`);
      const pathFields = contract.fields.filter((field) => field.in === "path");
      for (const field of pathFields) identifier(fieldName(field), `the path parameter ${field.id} of ${key}`);
      const paramFields = contract.fields.filter((field) => field.in !== "path");
      const valueBody = contract.body?.mode === "value" ? paramFields.find((field) => field.id === "body") : undefined;
      const required = paramFields.some((field) => field.required) || (contract.body?.required ?? false);
      const module = moduleOf(node);
      const params = paramFields.length
        ? { name: exports.declare(paramsTypeName(node.classes.ts, names.name), module, "type", `params of ${key}`).name, required }
        : undefined;
      const chain = chains.get(node)!;
      const pagerSymbol = contract.page?.symbols.ts;
      methods.push({
        contract,
        descriptor,
        node,
        module,
        name: names.name,
        path: [...chain, names.name],
        pathFields,
        paramFields,
        ...(valueBody ? { valueBody } : {}),
        ...(params ? { params } : {}),
        entry: entryOf(contract),
        constName: descriptorConstName(contract.canonical.full),
        ...(pagerSymbol ? { pager: { node: placeAt(pagerSymbol.path, "pager"), name: pagerSymbol.path.at(-1)!, path: pagerSymbol.path } } : {}),
        aliases: (names.aliases ?? []).map((alias) => ({ node: placeAt(alias, "alias"), name: alias.at(-1)!, path: alias })),
      });
    }
  }
  return { methods, byKey: new Map(methods.map((method) => [method.contract.key, method] as const)), chains, nodes, exports, moduleOf };
}

/** The SDK spelling of a field: its TypeScript symbol, else its wire name. */
export function fieldName(field: WireField): string {
  return field.symbols.ts?.name ?? field.wire;
}
