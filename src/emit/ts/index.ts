/**
 * The native TypeScript pack (design-pr6 4.5, lane TS steps E.1 and E.2).
 *
 * emit walks the model once (5.11): models per the type plan, one resource
 * file per ResourceNode, the client, the vendored runtime under sdk/core plus
 * the generated constants module, the user's hooks stub, the sdk.ts
 * re-export, the per-method and mechanics tests, and the package files. Every
 * file renders when first read. The switch (src/emit/switch/ts.ts) stays
 * legacy until lane TS flips it; tests call this pack directly.
 */
import { join } from "node:path";
import { kitFile, renderPart } from "../../codegen/file.js";
import { PROFILES } from "../../client/targets/registry.js";
import type { EmittedSymbols } from "../../client/bind.js";
import type { KitFile } from "../../kit/generate.js";
import type { OperationKey } from "../../match/key.js";
import type { ArgSlot, KwField, OpBinding } from "../../wirekit/protocol.js";
import type { EmitContext, EmitResult, EmitStats, LanguagePack, PackGate } from "../pack.js";
import { vendorRuntime } from "../vendor.js";
import { constantsText, emitClient } from "./client.js";
import { CHECK_CONFIG, emitPackage } from "./package.js";
import { lineCount } from "../stats.js";
import { CLIENT_MODULE, CORE_ROOT, RESOURCES_ROOT, TESTS_ROOT, TESTS_SUPPORT, TS_KIT_WRITER, tsPath } from "./layout.js";
import { emitModels } from "./models.js";
import { fieldName, kitPlan, type MethodPlan } from "./plan.js";
import { emitResources } from "./resources.js";
import { emitTests, invocation } from "./tests.js";

/** The `runtime` subject host: speaks the wirekit worker protocol, bindings of kind "adapter". */
export const TS_VECTOR_HOST = "runtime/ts/test/vector-host.ts";

const GATE_TIMEOUT_MS = 600_000;

/** How the kernel's TypeScript host calls a method: path values, then one params object (slot `params`, A1 and A2). */
function bindingOf(method: MethodPlan): OpBinding {
  const args: ArgSlot[] = method.pathFields.map((field) => ({ slot: "path", name: field.wire }));
  if (method.params) {
    const fields: KwField[] = method.paramFields
      .filter((field) => field !== method.valueBody && fieldName(field) !== field.wire)
      .map((field) => ({ wire: field.wire, name: fieldName(field) }));
    const body = method.contract.body
      ? method.valueBody ? { mode: "value" as const, name: fieldName(method.valueBody) } : { mode: "fields" as const }
      : undefined;
    args.push({ slot: "params", fields, ...(body ? { body } : {}) });
  }
  return { kind: "ts", path: [...method.path], args };
}

function methodOf(ctx: EmitContext, key: OperationKey): MethodPlan {
  const method = kitPlan(ctx).byKey.get(key);
  if (!method) throw new Error(`ts pack: ${key} has no TypeScript method (the ledger omits it, or it is not in the model)`);
  return method;
}

function statsOf(files: readonly KitFile[], operations: number): EmitStats {
  let resourceLines = 0;
  let modelLines = 0;
  let largest = { path: "", lines: 0 };
  for (const file of files) {
    const count = lineCount(file.text());
    if (file.path.startsWith(`${RESOURCES_ROOT}/`) || file.path === tsPath(CLIENT_MODULE)) resourceLines += count;
    if (file.path.startsWith("sdk/models/")) modelLines += count;
    if (count > largest.lines) largest = { path: file.path, lines: count };
  }
  return { operations, resourceLines, modelLines, files: files.length, largestFile: largest };
}

function emit(ctx: EmitContext): EmitResult {
  const plan = kitPlan(ctx);
  const testsOn = ctx.inputs.client.sdk?.tests !== false;
  const models = emitModels(ctx);
  const resources = emitResources(ctx);
  const client = emitClient(ctx, resources.files.map((file) => file.module));
  const vendored = vendorRuntime(ctx.runtime, { runtime: CORE_ROOT, tests: TESTS_SUPPORT }, constantsText(ctx), { tests: testsOn, otel: false });
  const files: KitFile[] = [
    ...models.map(kitFile),
    ...resources.files.map(kitFile),
    ...client.files,
    ...vendored.files,
    ...(testsOn ? emitTests(ctx).map(kitFile) : []),
  ];
  const placed = new Map([...client.methods, ...resources.methods].map((row) => [row.key, row] as const));
  const emitted: EmittedSymbols = {
    target: "ts",
    operations: plan.methods.map((method) => {
      const row = placed.get(method.contract.key);
      return { key: method.contract.key, path: method.path, ...(row?.pager ? { pager: row.pager } : {}), binding: bindingOf(method) };
    }),
  };
  let stats: EmitStats | undefined;
  return {
    files,
    emitted,
    stamp: vendored.stamp,
    get stats(): EmitStats {
      return (stats ??= statsOf(files, plan.methods.length));
    },
    packageFiles: emitPackage(ctx),
  };
}

export const tsPack: LanguagePack = {
  id: "ts",
  profile: PROFILES.ts,
  writer: TS_KIT_WRITER,
  emit,
  example(ctx, key) {
    const method = methodOf(ctx, key);
    const call = renderPart(invocation(ctx, method, false, "client").call, TS_KIT_WRITER);
    return method.entry === "list" ? `for await (const item of ${call}) console.log(item);` : `const result = await ${call};`;
  },
  binding(ctx, key) {
    return bindingOf(methodOf(ctx, key));
  },
  gates(kitDir: string): readonly PackGate[] {
    return [
      { id: "tsc-strict", command: "npx", args: ["--no-install", "tsc", "-p", CHECK_CONFIG], cwd: kitDir, timeoutMs: GATE_TIMEOUT_MS, level: "fast" },
      { id: "node-test", command: "node", args: ["--experimental-strip-types", "--test", `${TESTS_ROOT}/**/*.test.ts`], cwd: kitDir, timeoutMs: GATE_TIMEOUT_MS, level: "full" },
    ];
  },
  vectors: {
    targets: ["ts"],
    runtimeHost(packageRootDir: string, scratch: string) {
      return {
        command: process.execPath,
        args: ["--experimental-strip-types", join(packageRootDir, TS_VECTOR_HOST), "--scratch", scratch],
        cwd: scratch,
      };
    },
  },
};

export { emitApiMd } from "./apimd.js";
export { emitModels } from "./models.js";
export { emitResources, type EmittedMethod } from "./resources.js";
export { emitClient } from "./client.js";
export { emitTests } from "./tests.js";
export { emitPackage } from "./package.js";
