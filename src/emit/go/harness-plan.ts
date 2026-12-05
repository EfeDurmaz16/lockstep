/**
 * What `lockstep check` needs to drive a native Go kit (design-pr6 6.6): per
 * operation, the service method, the pager, the path argument types, the
 * body and params types, and the result kind, read from the same pack run
 * that wrote the kit. It replaces the plan the legacy src/go/emit.ts
 * returned, in the same shape, so src/go/harness.ts changes only at its
 * call sites.
 *
 * Pure apart from reading runtime/ (the contract and VERSION) through
 * loadRuntimePacks.
 */
import type { ApiIR, Operation, Schema } from "../../ir.js";
import { operationsOf } from "../../ir.js";
import { indexGraph } from "../../graph/index.js";
import { legacyKeyOf, legacyNamesOfKit, type LegacyNames } from "../../legacy-emit/adapter.js";
import type { GenerationInputs } from "../../kit/inputs.js";
import { packageRoot } from "../../package-root.js";
import type { OperationKey } from "../../match/key.js";
import { emitContextOf } from "../registry.js";
import { loadRuntimePacks } from "../vendor.js";
import type { EmitContext } from "../pack.js";
import { GO_FLOOR } from "./kit.js";
import { goEmitOf } from "./index.js";
import type { GoScalar } from "./models.js";
import type { GoMethod } from "./resources.js";

export type GoResultKind = "none" | "pointer" | "value" | "stream" | "download";

/** One params struct member, with the schema the harness coerces a scenario value by. */
export interface GoParamField {
  readonly location: "query" | "header" | "cookie";
  readonly wire: string;
  readonly field: string;
  /** JSON tag the harness keys a scenario value by. */
  readonly tag: string;
  readonly scalar?: GoScalar;
  readonly required: boolean;
  readonly schema: Schema;
}

export interface GoOperationPlan {
  /** Index in operationsOf(api). */
  readonly index: number;
  readonly route: string;
  readonly service: string;
  readonly method: string;
  readonly pager?: string;
  readonly pathArgs: readonly { readonly wire: string; readonly scalar: GoScalar; readonly type: string }[];
  readonly body?: { readonly type: string; readonly optional: boolean; readonly encoding: string };
  readonly params?: { readonly type: string; readonly byValue: boolean; readonly fields: readonly GoParamField[] };
  readonly result: { readonly kind: GoResultKind; readonly type: string };
}

export interface GoKitPlan {
  readonly module: string;
  readonly pkg: string;
  /** The env names NewClient reads: the kit's credential name and its base URL name. */
  readonly tokenEnv: string;
  readonly baseUrlEnv: string;
  readonly floor: string;
  readonly operations: readonly GoOperationPlan[];
  /** Go struct name to the JSON members its schema declares; the harness flags any a decoded value keeps in ExtraFields. */
  readonly declared: Readonly<Record<string, readonly string[]>>;
  /** Set when the module cannot express part of the API; the check reports it. The native pack refuses instead, so it stays unset. */
  readonly unsupported?: string;
}

const ANY: Schema = { kind: "any" };

function paramSchema(op: Operation | undefined, location: GoParamField["location"], wire: string): Schema {
  if (!op) return ANY;
  const list = location === "query" ? op.queryParams : location === "header" ? op.headerParams : op.cookieParams;
  const lower = wire.toLowerCase();
  const found = list.find((param) => (location === "header" ? param.name.toLowerCase() === lower : param.name === wire));
  return found?.schema ?? ANY;
}

function resultKind(method: GoMethod): GoResultKind {
  switch (method.result.kind) {
    case "none": return "none";
    case "stream": return "stream";
    case "bytes": return "download";
    case "pointer": return "pointer";
    default: return "value";
  }
}

/** The harness plan of a pack run. `ops` maps each key to its legacy operation and its index in operationsOf(api). */
export function goHarnessPlan(ctx: EmitContext, ops: ReadonlyMap<OperationKey, { readonly op: Operation; readonly index: number }>): GoKitPlan {
  const emit = goEmitOf(ctx);
  const operations: GoOperationPlan[] = [];
  for (const method of emit.methods.values()) {
    const found = ops.get(method.key);
    if (!found) continue;
    operations.push({
      index: found.index,
      route: method.key,
      service: method.service,
      method: method.name,
      ...(method.pager ? { pager: method.pager.name } : {}),
      pathArgs: method.pathArgs.map((arg) => ({ wire: arg.wire, scalar: arg.type.scalar ?? "string", type: arg.type.text })),
      ...(method.body ? { body: { type: method.body.text, optional: method.body.optional, encoding: method.body.encoding } } : {}),
      ...(method.params ? {
        params: {
          type: method.params.sym.name,
          byValue: method.params.byValue,
          fields: method.params.fields.map((field) => ({
            location: field.location,
            wire: field.wire,
            field: field.name,
            tag: field.tag,
            ...(field.type.scalar ? { scalar: field.type.scalar } : {}),
            required: field.required,
            schema: paramSchema(found.op, field.location, field.wire),
          })),
        },
      } : {}),
      result: { kind: resultKind(method), type: method.result.text },
    });
  }
  operations.sort((a, b) => a.index - b.index);
  return {
    module: ctx.model.identity.packages.goModule,
    pkg: ctx.model.identity.packages.goPackage,
    tokenEnv: ctx.constants.credentialEnv,
    baseUrlEnv: ctx.constants.baseUrlEnv,
    floor: GO_FLOOR,
    operations,
    declared: emit.declared,
  };
}

/**
 * The Go plan of a generated kit, from the same model the kit was generated with: the view planned with the
 * kit's own lockstep.lock pins (or `planned`, when the caller holds the kit's model). The module path is the
 * kit's go.mod when it has one.
 */
export function goPlanFor(api: ApiIR, files: Readonly<Record<string, string>>, planned?: LegacyNames): GoKitPlan {
  const names = planned ?? legacyNamesOfKit(api, files);
  // The pack reads only `client.sdk` and `runtimes` from the inputs; the plan does not depend on the kit's sdk options.
  const inputs = { client: { sdk: { tests: false } }, runtimes: loadRuntimePacks(packageRoot()) } as unknown as GenerationInputs;
  const ctx = emitContextOf(names.model, names.graph, indexGraph(names.graph), inputs, "go");
  const all = operationsOf(api);
  const ops = new Map<OperationKey, { op: Operation; index: number }>();
  all.forEach((op, index) => {
    try {
      ops.set(legacyKeyOf(names, op), { op, index });
    } catch {
      // An operation the planned view leaves out has no Go method.
    }
  });
  const plan = goHarnessPlan(ctx, ops);
  const module = /^module\s+(\S+)/m.exec(files["go/go.mod"] ?? "")?.[1];
  return module ? { ...plan, module } : plan;
}
