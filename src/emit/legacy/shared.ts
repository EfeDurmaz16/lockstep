/**
 * What the legacy SDK emitters read, and what they hand back to kitGroups
 * (design-pr6 4.5, the per-language seam). Each language's legacy body lives
 * in src/emit/legacy/<lang>.ts, moved unchanged out of src/legacy-emit/kit.ts,
 * and is reached only through src/emit/switch/<lang>.ts. A lane flips its
 * switch to native and deletes its legacy file; this file goes in stage X.
 *
 * Exempt from the no-text-patching rule of design-pr6 decision 0.5 until then:
 * applyErrorNames is the legacy error rename, kept byte for byte.
 */
import type { EmittedSymbols } from "../../client/bind.js";
import type { SurfaceBindingExtras } from "../../client/manifest.js";
import type { KitIdentity } from "../../client/model.js";
import type { ExampleHints } from "../../example-synth.js";
import type { ApiIR } from "../../ir.js";
import type { LegacyNames } from "../../legacy-emit/adapter.js";
import type { GenerateOptions } from "../../legacy-emit/plan.js";
import type { DocsLookup } from "../../legacy-emit/shared.js";

/** Everything one legacy SDK emitter is rendered from. Built once by kitGroups. */
export interface LegacySdkBuild {
  readonly api: ApiIR;
  readonly planned: LegacyNames;
  readonly options: GenerateOptions;
  readonly docs: DocsLookup;
  readonly hints: ExampleHints | undefined;
  readonly identity: KitIdentity;
  readonly pythonFloor: string;
  /** Where the emitter records the symbols it wrote, for bind. */
  readonly emitted: EmittedSymbols[];
}

/** The SDK inputs of the packages group (packageArtifactFiles) a language supplies. */
export interface SdkPackageSources {
  readonly sdkTs?: string;
  readonly sdkModules?: Record<string, string>;
  readonly sdkPy?: string;
  readonly pyModules?: Record<string, string>;
}

export interface LegacySdkResult {
  /** The SDK files of the language's emitter group (the group adds adapter and webhooks files itself). */
  readonly files: Readonly<Record<string, string>>;
  readonly package: SdkPackageSources;
  /** Go only: what the Go emitter alone decides, for the v2 manifest. */
  readonly extras?: SurfaceBindingExtras;
}

export type LegacySdk = (build: LegacySdkBuild) => LegacySdkResult;

export function applyErrorNames(source: string, errors: Record<string, string>): string {
  let out = source;
  for (const [from, to] of Object.entries(errors)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(from) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(to)) continue;
    out = out.split(from).join(to);
  }
  return out;
}
