/**
 * The native Go pack (design-pr6 4.5, 4.7, 5.11; steps E.1 and E.2). One root
 * package at go/ (client.go, option.go, errors.go, doc.go, one file per
 * service, models_<group>.go, the user-owned hooks.go, the tests) on the
 * runtime vendored byte for byte at go/internal/runtime with its generated
 * constants.go, and go/otel only when sdk.otel is on.
 *
 * generateKit reaches it through sdkGroups (src/emit/registry.ts); tests call
 * it directly. The vector host for the runtime subject is the
 * runtime's own program (`go run ./cmd/vectorhost` in runtime/go).
 *
 * Pure: gates() only builds a command list.
 */
import { join } from "node:path";
import { kitFile } from "../../codegen/file.js";
import type { EmittedSymbols } from "../../client/bind.js";
import { PROFILES } from "../../client/targets/registry.js";
import type { KitFile } from "../../kit/generate.js";
import type { OperationKey } from "../../match/key.js";
import type { OpBinding } from "../../wirekit/protocol.js";
import type { EmitContext, EmitResult, EmitStats, LanguagePack, PackGate } from "../pack.js";
import { lineCount } from "../stats.js";
import { vendorRuntime } from "../vendor.js";
import { emitApiMd } from "./apimd.js";
import { declareRoot, emitClient, emitErrors, emitHooks, emitOptions, emitPackageDoc } from "./client.js";
import { constantsFile } from "./constants.js";
import { exampleSource, type GoUnions } from "./examples.js";
import { GO_OTEL_DIR, GO_ROOT, GO_RUNTIME_DIR, goKitOf } from "./kit.js";
import { GoModels } from "./models.js";
import { emitPackage, withOtelModule } from "./package.js";
import { emitResources, type GoMethod } from "./resources.js";
import { emitTests } from "./tests.js";

/** The `runtime` subject host package, relative to runtime/go. */
export const GO_VECTOR_HOST = "./cmd/vectorhost";

/** Everything one emit produced, kept per context so binding() and example() do not render twice. */
interface GoEmit {
  readonly result: EmitResult;
  readonly methods: ReadonlyMap<OperationKey, GoMethod>;
  readonly apiMd: string;
  /** Go struct name to the wire members its schema declares, for the check harness. */
  readonly declared: Readonly<Record<string, readonly string[]>>;
  /** The variants of each declared union, for the examples. */
  readonly unions: GoUnions;
}

const EMITS = new WeakMap<EmitContext, GoEmit>();

function build(ctx: EmitContext): GoEmit {
  const known = EMITS.get(ctx);
  if (known) return known;
  const kit = goKitOf(ctx);
  const models = new GoModels(kit);
  const root = declareRoot(kit, models);
  kit.scope.declare("NewClient", `${GO_ROOT}/client`, "value", "the constructor");
  const modelFiles = models.emitModels();
  const resources = emitResources(kit, models, root);
  const sources = [
    emitClient(kit, root, resources.services, resources.needs),
    emitOptions(kit, root),
    emitErrors(kit, root),
    ...resources.files,
    ...modelFiles,
  ];
  const constants = kitFile(constantsFile(kit));
  const vendored = vendorRuntime(ctx.runtime, { runtime: GO_RUNTIME_DIR, otel: GO_OTEL_DIR }, constants.text(), { tests: kit.tests, otel: kit.otel });
  const runtime = kit.otel ? withOtelModule(kit, vendored.files, vendored.stamp) : vendored;
  const hooks: KitFile = { ...kitFile(emitHooks(kit, root)), ownership: "user" };
  const tests = kit.tests ? emitTests(kit, models, root, resources.methods).map(kitFile) : [];
  const files: KitFile[] = [...sources.map(kitFile), emitPackageDoc(kit), hooks, ...emitPackage(kit), ...tests, ...runtime.files];

  const resourcePaths = new Set(resources.files.map((file) => file.path));
  const modelPaths = new Set(modelFiles.map((file) => file.path));
  let resourceLines = 0;
  let modelLines = 0;
  let largest = { path: "", lines: 0 };
  for (const file of files) {
    const lines = lineCount(file.text());
    if (resourcePaths.has(file.path)) resourceLines += lines;
    if (modelPaths.has(file.path)) modelLines += lines;
    if (lines > largest.lines) largest = { path: file.path, lines };
  }
  const stats: EmitStats = { operations: resources.methods.length, resourceLines, modelLines, files: files.length, largestFile: largest };
  const emitted: EmittedSymbols = { target: "go", operations: resources.methods.map((method) => method.emitted) };
  const apiMd = emitApiMd(resources.methods);
  const out: GoEmit = {
    result: { files, emitted, stamp: runtime.stamp, stats, apiMd },
    methods: new Map(resources.methods.map((method) => [method.key, method] as const)),
    apiMd,
    declared: models.declaredMembers(),
    unions: models.unionVariants(),
  };
  EMITS.set(ctx, out);
  return out;
}

/** One pack run's methods and declared struct members, for the check harness plan (harness-plan.ts). */
export function goEmitOf(ctx: EmitContext): Pick<GoEmit, "methods" | "declared" | "unions"> {
  return build(ctx);
}

/** The api.md section of the Go SDK, for stage I's api.md. */
export function goApiMd(ctx: EmitContext): string {
  return build(ctx).apiMd;
}

function methodOf(ctx: EmitContext, key: OperationKey): GoMethod {
  const method = build(ctx).methods.get(key);
  if (!method) throw new Error(`go pack: ${key} has no Go method (the ledger omits it, or it has no descriptor)`);
  return method;
}

function gate(id: string, command: string, args: string[], cwd: string, level: PackGate["level"], timeoutMs: number): PackGate {
  return { id, command, args, cwd, timeoutMs, level };
}

export const goPack: LanguagePack = {
  id: "go",
  profile: PROFILES.go,
  writer: { language: "go" },
  emit(ctx) {
    return build(ctx).result;
  },
  example(ctx, key) {
    return exampleSource(methodOf(ctx, key), ctx.model.identity.packages.goPackage, build(ctx).unions);
  },
  binding(ctx, key): OpBinding {
    return methodOf(ctx, key).binding;
  },
  gates(kitDir) {
    const cwd = join(kitDir, GO_ROOT);
    return [
      // Offline: GOPROXY=off, the local toolchain, standard library only; nothing generated runs.
      gate("gofmt", "gofmt", ["-l", "."], cwd, "offline", 120_000),
      gate("go-vet", "go", ["vet", "./..."], cwd, "offline", 600_000),
      gate("go-build", "go", ["build", "./..."], cwd, "offline", 600_000),
      gate("go-test", "go", ["test", "-count=1", "./..."], cwd, "full", 900_000),
    ];
  },
  vectors: {
    targets: ["go"],
    runtimeHost(packageRootDir: string, scratch: string) {
      return { command: "go", args: ["run", GO_VECTOR_HOST, "--scratch", scratch], cwd: join(packageRootDir, "runtime/go") };
    },
  },
};
