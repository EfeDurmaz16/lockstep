/**
 * A test-only language pack (design-pr6 G6-13 and cut C10): it proves a pack
 * needs no file outside its folder and a registry to emit. It writes one file,
 * the operations of the model with their descriptor routes, through the same
 * LanguagePack interface the built-in packs implement. No product registry
 * lists it; test/pack-stub.test.ts registers it in its own.
 */
import { PROFILES } from "../../../client/targets/registry.js";
import { PackNotBuilt, type EmitContext, type EmitResult, type LanguagePack } from "../../pack.js";

const FILE = "stub/operations.txt";

function render(ctx: EmitContext): string {
  const lines = [...ctx.descriptors.values()].map((descriptor) => `${descriptor.id} ${descriptor.method.toUpperCase()} ${descriptor.path}`);
  return `${ctx.constants.product} ${ctx.constants.runtimeVersion}\n${lines.join("\n")}\n`;
}

export const stubPack: LanguagePack = {
  id: "stub",
  profile: PROFILES.ts,
  writer: { language: "ts" },
  emit(ctx: EmitContext): EmitResult {
    let text: string | undefined;
    const body = (): string => (text ??= render(ctx));
    return {
      files: [{ path: FILE, text: body }],
      emitted: { target: "ts", operations: [] },
      stamp: { target: "ts", version: ctx.runtime.version, sourceSha256: ctx.runtime.sourceSha256, root: "stub", rewrites: [], files: [] },
      stats: {
        operations: ctx.descriptors.size,
        resourceLines: 0,
        modelLines: 0,
        files: 1,
        largestFile: { path: FILE, lines: ctx.descriptors.size + 1 },
      },
    };
  },
  example() {
    throw new PackNotBuilt("stub", "example");
  },
  binding() {
    return { kind: "adapter" };
  },
  gates() {
    return [];
  },
  vectors: {
    targets: [],
    runtimeHost() {
      throw new PackNotBuilt("stub", "runtimeHost");
    },
  },
};
