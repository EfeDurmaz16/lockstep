/**
 * The legacy Go SDK group body and goExtras, moved unchanged out of
 * src/legacy-emit/kit.ts (design-pr6 4.5). Lane GO deletes this file when it
 * flips src/emit/switch/go.ts to native.
 */
import { generateGoKit } from "../../go/emit.js";
import type { SurfaceBindingExtras } from "../../client/manifest.js";
import { legacyKeyOf } from "../../legacy-emit/adapter.js";
import type { LegacySdkBuild, LegacySdkResult } from "./shared.js";

export function legacyGoSdk(build: LegacySdkBuild): LegacySdkResult {
  const { api, planned, options, identity, emitted } = build;
  const version = identity.version;
  const goKit = generateGoKit(api, {
    planned,
    version,
    product: identity.clientClass.ts.replace(/Client$/, "") || api.name,
    repository: options.publish?.repository,
  });
  const goPlan = goKit.plan;
  emitted.push(goKit.emitted);
  // What only the Go emitter decides (the body and params types, the path argument scalars), for the v2 manifest.
  const ops = api.resources.flatMap((resource) => resource.operations);
  const extras: SurfaceBindingExtras = {
    go: new Map((goPlan?.operations ?? []).flatMap((row) => {
      const op = ops[row.index];
      if (!op) return [];
      return [[legacyKeyOf(planned, op), {
        pathArgs: row.pathArgs.map((arg) => ({ wire: arg.wire, scalar: arg.scalar })),
        ...(row.body ? { body: { type: row.body.type, optional: row.body.optional, encoding: row.body.encoding } } : {}),
        ...(row.params ? { params: { type: row.params.type, byValue: row.params.byValue } } : {}),
      }] as const];
    })),
  };
  return { files: goKit.files, package: {}, extras };
}
