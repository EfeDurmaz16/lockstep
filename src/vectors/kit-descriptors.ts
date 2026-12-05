/**
 * The descriptors a generated kit actually rendered, per language, next to what descriptorOf gives for the same
 * spec (gate G6-17, design-pr6 5.8). `lockstep vectors descriptors <spec> --kit <dir>` prints this. The rendered
 * side is read from the kit's own source files with the literal readers of src/emit/descriptor-read.ts, so it
 * holds whatever shape the writers emit; the comparison is canonical JSON, field by field, with no knowledge of
 * the descriptor's fields.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { ClientModel } from "../client/model.js";
import { canonicalJson } from "../corpus-registry.js";
import { SDK_TARGETS, type SdkTarget } from "../emit/contract.js";
import { readDescriptorConstants, type DescriptorJsonValue } from "../emit/descriptor-read.js";
import { descriptorsOf } from "../emit/descriptor.js";
import type { ApiGraph } from "../graph/types.js";

export const KIT_DESCRIPTORS_SCHEMA = "lockstep.kit-descriptors/v1";

export interface TargetDescriptors {
  /** Kit-relative source files that declare at least one descriptor. */
  readonly files: readonly string[];
  /** Operation key to the literal read back from the kit. */
  readonly rendered: Readonly<Record<string, DescriptorJsonValue>>;
  /** Operation key to descriptorOf's value for the target, as descriptorJson writes it. */
  readonly expected: Readonly<Record<string, DescriptorJsonValue>>;
  /** Literals that did not read, and operations rendered twice with different values. */
  readonly errors: readonly string[];
}

export interface KitDescriptors {
  readonly schema: typeof KIT_DESCRIPTORS_SCHEMA;
  readonly kit: string;
  readonly targets: Readonly<Record<SdkTarget, TargetDescriptors>>;
}

export type ParityProblem = { readonly target: SdkTarget; readonly key: string; readonly problem: "differs" | "missing" | "extra" };

/** The source trees each language's descriptors live in: the vendored runtimes and the tests are left out. */
const ROOTS: Record<SdkTarget, { dir: string; extension: string; skip: RegExp }> = {
  ts: { dir: "sdk", extension: ".ts", skip: /^sdk\/core\/|\.d\.ts$/ },
  python: { dir: "src", extension: ".py", skip: /\/_runtime\/|\/tests?\// },
  go: { dir: "go", extension: ".go", skip: /^go\/internal\/|_test\.go$/ },
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name === "__pycache__" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

/** Every descriptor literal of one language in the kit at `kitDir`, read back and keyed by its operation key. */
export function renderedDescriptors(kitDir: string, target: SdkTarget): Omit<TargetDescriptors, "expected"> {
  const root = ROOTS[target];
  const base = join(kitDir, root.dir);
  const files: string[] = [];
  const rendered: Record<string, DescriptorJsonValue> = {};
  const errors: string[] = [];
  if (!existsSync(base)) return { files, rendered, errors: [`no ${root.dir}/ in the kit`] };
  for (const path of walk(base)) {
    const rel = relative(kitDir, path).split(sep).join("/");
    if (!rel.endsWith(root.extension) || root.skip.test(rel)) continue;
    let found;
    try {
      found = readDescriptorConstants(target, readFileSync(path, "utf8"));
    } catch (error) {
      errors.push(`${rel}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!found.length) continue;
    files.push(rel);
    for (const { name, value } of found) {
      const key = value && typeof value === "object" && !Array.isArray(value) && typeof value.key === "string" ? value.key : `${rel}#${name}`;
      const previous = rendered[key];
      if (previous !== undefined && canonicalJson(previous) !== canonicalJson(value)) errors.push(`${rel}: ${name} renders ${key} again with another value`);
      rendered[key] = value;
    }
  }
  return { files, rendered, errors };
}

/** The kit's rendered descriptors beside descriptorOf's for the model the kit was generated from. */
export function kitDescriptors(kitDir: string, model: ClientModel, graph: ApiGraph): KitDescriptors {
  const targets = {} as Record<SdkTarget, TargetDescriptors>;
  for (const target of SDK_TARGETS) {
    const expected: Record<string, DescriptorJsonValue> = {};
    for (const [key, descriptor] of descriptorsOf(model, graph, target)) expected[key] = JSON.parse(canonicalJson(descriptor)) as DescriptorJsonValue;
    targets[target] = { ...renderedDescriptors(kitDir, target), expected };
  }
  return { schema: KIT_DESCRIPTORS_SCHEMA, kit: kitDir, targets };
}

/** Operations whose rendering differs from descriptorJson, is missing, or has no descriptor to compare with. */
export function parityProblems(dump: KitDescriptors): ParityProblem[] {
  const out: ParityProblem[] = [];
  for (const target of SDK_TARGETS) {
    const { rendered, expected } = dump.targets[target];
    for (const key of Object.keys(expected).sort()) {
      if (!(key in rendered)) out.push({ target, key, problem: "missing" });
      else if (canonicalJson(rendered[key]) !== canonicalJson(expected[key])) out.push({ target, key, problem: "differs" });
    }
    for (const key of Object.keys(rendered).sort()) if (!(key in expected)) out.push({ target, key, problem: "extra" });
  }
  return out;
}
