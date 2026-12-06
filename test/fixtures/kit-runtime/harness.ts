/**
 * Shared pieces of the kit runtime core tests (design-pr7 stage R1): kit tables planned from real specs with T0's
 * buildKitTable, the Harbor kit generated into a temp directory with its real TypeScript client, a scripted fake
 * SdkBridge for the pure logic above the bridge, the context builders, and a seeded value generator over the shape
 * table. The network tests use the real client on wirekit's recording server; the fake bridge never stands in for HTTP.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { planClient } from "../../../src/client/plan.js";
import { indexGraph } from "../../../src/graph/index.js";
import { graphOfView, legacyApi } from "../../../src/graph/legacy.js";
import { generateKit, kitFiles } from "../../../src/kit/generate.js";
import { inputsOf, resolveInputs } from "../../../src/kit/inputs.js";
import { buildKitTable } from "../../../src/kit-table/build.js";
import { createDeadline } from "../../../src/kit-runtime/core/deadline.js";
import type { ResolvedTarget } from "../../../src/kit-runtime/core/credentials.js";
import type { InvokeContext } from "../../../src/kit-runtime/core/invoke.js";
import type { KitTable, OperationRow, ScalarRow, ShapeRow, UseRow } from "../../../src/kit-runtime/core/row.js";
import { tableFromMemory } from "../../../src/kit-runtime/core/row.js";
import type { Consent } from "../../../src/kit-runtime/core/safety.js";
import type { SdkBridge, SdkCallInput, SdkCallOptions, SdkFailure, SdkNext, SdkPage, SdkResponseMeta } from "../../../src/kit-runtime/core/sdk-bridge.js";
import { resolveUse, typeLookup, type TypeLookup } from "../../../src/kit-runtime/core/shapes.js";
import type { TsClientLike } from "../../../src/kit-runtime/core/ts-bridge.js";
import { WarningLog } from "../../../src/kit-runtime/core/warnings.js";
import { writeGenerated } from "../../../src/write.js";

export const ROOT = resolve(".");

/* ------------------------------------------------------------------------
 * Specs and tables
 * --------------------------------------------------------------------- */

/** The gate specs the bench pins (corpus/gate/manifest.json), read from BENCH_CACHE when it holds them. */
const PINNED: Record<string, string> = {
  resend: "specs/e706637116ab3cf6b3ca99854c4cab4933a193c607b2b18b9d79c0cb16c68dd8.yaml",
  "hetzner-cloud": "specs/772d662e1336ea01925ba30381f47d5c0e23265767dcf9399983aba3dada082a.json",
  "adyen-checkout": "specs/cc68947b5ef67aea4fd87abb9b7b3a2070e7659e81e0f997bb52b85849877f4c.json",
  github: "specs/f7a3de68869181d34b232d88840d31f8157ade45cad1746eaab90cd3c801b31c.json",
};

/**
 * The spec file of a kit by id. Harbor is in the repo. Adyen Checkout is the pinned gate spec when BENCH_CACHE holds
 * it, else corpus/raw/adyen-checkout.json (the same 28 operations, another revision of v71). The others need
 * BENCH_CACHE; undefined when it does not hold them.
 */
export function specFor(id: "harbor" | "resend" | "hetzner-cloud" | "adyen-checkout" | "github" | "money-moves" | "page-styles"): string | undefined {
  if (id === "harbor") return join(ROOT, "examples/harbor/openapi.yaml");
  if (id === "money-moves" || id === "page-styles") return join(ROOT, `bench/data/traps/${id}.yaml`);
  const cached = process.env.BENCH_CACHE ? join(process.env.BENCH_CACHE, PINNED[id]!) : undefined;
  if (cached && existsSync(cached)) return cached;
  if (id === "adyen-checkout") return join(ROOT, "corpus/raw/adyen-checkout.json");
  return undefined;
}

const tables = new Map<string, KitTable>();

/** The kit table `lockstep generate` plans for a spec with no project file. */
export function planTable(spec: string): KitTable {
  let table = tables.get(spec);
  if (!table) {
    const text = readFileSync(spec, "utf8");
    const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text });
    const graph = graphOfView(legacyApi(spec, { text }));
    const index = indexGraph(graph);
    table = buildKitTable(graph, index, planClient(graph, inputs.client, inputs.lock));
    tables.set(spec, table);
  }
  return table;
}

export function typesOfTable(table: KitTable): TypeLookup {
  return typeLookup(table.types);
}

export function rowOf(table: KitTable, key: string): OperationRow {
  const row = table.operations.find((candidate) => candidate.key === key);
  if (!row) throw new Error(`no operation ${key} in the table`);
  return row;
}

/* ------------------------------------------------------------------------
 * The Harbor kit and its real TypeScript client
 * --------------------------------------------------------------------- */

export interface GeneratedKit { dir: string; table: KitTable; Client: new (options?: Record<string, unknown>) => TsClientLike; cleanup(): void }

/** The kit of a spec, written to a temp directory the way `lockstep generate` writes it, with its client class. */
export async function generatedKit(spec: string, prefix: string): Promise<GeneratedKit> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const text = readFileSync(spec, "utf8");
  const inputs = resolveInputs(dir, { cwd: dir, project: null, specOverride: spec, specText: text });
  const view = legacyApi(spec, { text });
  writeGenerated(dir, kitFiles(generateKit(graphOfView(view), inputs, { view })));
  const mod = (await import(pathToFileURL(join(dir, "sdk", "index.ts")).href)) as Record<string, unknown>;
  const found = Object.entries(mod).find(([name, value]) => name.endsWith("Client") && typeof value === "function");
  if (!found) throw new Error("the kit exports no client class");
  return { dir, table: planTable(spec), Client: found[1] as GeneratedKit["Client"], cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/* ------------------------------------------------------------------------
 * Contexts
 * --------------------------------------------------------------------- */

export function consentOf(partial: Partial<Omit<Consent, "preApproved">> & { preApproved?: boolean | ((row: OperationRow) => boolean) } = {}): Consent {
  const pre = partial.preApproved;
  return {
    surface: partial.surface ?? "cli",
    yes: partial.yes ?? false,
    ...(partial.typed !== undefined ? { typed: partial.typed } : {}),
    ...(partial.approval !== undefined ? { approval: partial.approval } : {}),
    readOnly: partial.readOnly ?? false,
    interactive: partial.interactive ?? false,
    preApproved: typeof pre === "function" ? pre : () => pre === true,
  };
}

export function targetOf(baseUrl: string, partial: Partial<ResolvedTarget> = {}): ResolvedTarget {
  return { baseUrl, baseUrlSource: "flag", credential: { env: "HARBOR_API_KEY", value: "sk_test_runtime_core_0001", source: "env" }, extra: {}, production: false, ...partial };
}

let ids = 0;
export function contextOf(table: KitTable, sdk: SdkBridge, target: ResolvedTarget, partial: Partial<InvokeContext> = {}): InvokeContext {
  return {
    table: tableFromMemory(table),
    sdk,
    target,
    consent: consentOf(),
    deadline: createDeadline(10_000),
    surface: "cli",
    mode: "call",
    dryRun: false,
    strip: false,
    newId: () => `key-${(ids += 1)}`,
    warnings: new WarningLog(),
    ...partial,
  };
}

/* ------------------------------------------------------------------------
 * A scripted fake bridge, for the pure logic above the bridge only
 * --------------------------------------------------------------------- */

export type FakeStep =
  | { value: unknown; status?: number; headers?: Record<string, string>; attempts?: number }
  | { page: unknown[]; hasNext: boolean; token?: string; next?: SdkNext; attempts?: number }
  | { failure: Partial<SdkFailure> & Pick<SdkFailure, "kind" | "sent"> };

export interface FakeCall { kind: "call" | "page" | "stream"; key: string; input: SdkCallInput; options: SdkCallOptions & { token?: string; pageSize?: number } }

class FakeFailure extends Error {
  constructor(readonly failure: SdkFailure) {
    super(failure.message);
  }
}

/** A bridge that answers from `steps` in order (the last step repeats) and records every call it gets. */
export function fakeBridge(steps: FakeStep[] = [{ value: { ok: true } }]): SdkBridge & { calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  let at = 0;
  const next = (): FakeStep => steps[Math.min(at++, steps.length - 1)]!;
  const meta = (step: { status?: number; headers?: Record<string, string>; attempts?: number }): SdkResponseMeta => ({ status: step.status ?? 200, headers: step.headers ?? {}, attempts: step.attempts ?? 1, waitedMs: 0 });
  const fail = (step: Extract<FakeStep, { failure: unknown }>): never => {
    throw new FakeFailure({ message: "scripted failure", retryable: false, attempts: 1, ...step.failure });
  };
  return {
    calls,
    async call(key, input, options) {
      calls.push({ kind: "call", key, input, options });
      const step = next();
      if ("failure" in step) return fail(step);
      if ("page" in step) return { value: step.page, meta: meta({}) };
      return { value: step.value, meta: meta(step) };
    },
    async page(key, input, options): Promise<SdkPage> {
      calls.push({ kind: "page", key, input, options });
      const step = next();
      if ("failure" in step) return fail(step);
      if (!("page" in step)) return { items: [], body: step.value, meta: meta(step), hasNext: false };
      return { items: step.page, body: { data: step.page }, meta: meta({ attempts: step.attempts ?? 1 }), hasNext: step.hasNext, ...(step.token !== undefined ? { token: step.token } : {}), ...(step.next ? { next: step.next } : {}) };
    },
    stream(key, input, options) {
      calls.push({ kind: "stream", key, input, options });
      const step = next();
      return {
        async *[Symbol.asyncIterator]() {
          if ("failure" in step) return fail(step);
          if ("page" in step) yield* step.page;
        },
      };
    },
    classify(error) {
      return error instanceof FakeFailure ? error.failure : undefined;
    },
  };
}

/* ------------------------------------------------------------------------
 * Seeded values over the shape table
 * --------------------------------------------------------------------- */

export interface ValueGenerator { value(use: UseRow, direction: "request" | "response"): unknown }

/** Mostly valid values with seeded mutations: wrong types, missing and extra fields, out-of-range numbers, null. */
export function valueGenerator(types: TypeLookup, random: () => number, options: { mutate?: number; maxDepth?: number } = {}): ValueGenerator {
  const mutate = options.mutate ?? 0.06;
  const maxDepth = options.maxDepth ?? 6;
  const chance = (p: number): boolean => random() < p;
  const int = (min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const WORDS = ["a", "acme", "Ada", "x_1", "2026-11-18T00:00:00Z", "ord_1", "", "über", "é", "😀", "id-42", "OPEN", "open", "12345678901234567", "1.5"];
  const junk = (depth: number): unknown => {
    switch (int(0, 6)) {
      case 0: return null;
      case 1: return pick(WORDS);
      case 2: return int(-5, 1000);
      case 3: return random() * 100 - 50;
      case 4: return chance(0.5);
      case 5: return depth > 2 ? [] : [junk(depth + 1)];
      default: return depth > 2 ? {} : { [pick(WORDS) || "k"]: junk(depth + 1) };
    }
  };
  const scalar = (row: ScalarRow, direction: "request" | "response"): unknown => {
    switch (row.k) {
      case "string": {
        const min = row.minLength ?? 0;
        const max = row.maxLength ?? Math.max(min, 12);
        if (chance(0.7)) {
          const length = int(min, Math.min(max, min + 12));
          let text = "";
          while (text.length < length) text += pick(["a", "b", "Z", "1", "-", "é", "😀"]);
          return [...text].slice(0, length).join("");
        }
        return pick(WORDS);
      }
      case "integer":
      case "number": {
        if (direction === "response" && chance(0.03)) return pick(["12345678901234567890", "-99999999999999999", "123"]);
        const low = row.min ?? (row.xmin !== undefined ? row.xmin + 1 : -10);
        const high = row.max ?? (row.xmax !== undefined ? row.xmax - 1 : 1000);
        let value = chance(0.85) ? int(Math.ceil(Math.min(low, high)), Math.floor(Math.max(low, high))) : int(-100000, 100000);
        if (row.multipleOf && chance(0.7)) value = Math.round(value / row.multipleOf) * row.multipleOf;
        return row.k === "number" && chance(0.3) ? value + 0.5 : value;
      }
      case "boolean": return chance(0.5);
      case "literal": return chance(0.9) ? row.value : pick(WORDS);
      case "binary": return pick(WORDS);
      case "null": return null;
      case "unknown": return junk(0);
    }
  };
  const gen = (use: UseRow, direction: "request" | "response", depth: number): unknown => {
    if (chance(mutate)) return junk(depth);
    let resolved;
    try {
      resolved = resolveUse(use, types);
    } catch {
      return junk(depth);
    }
    if (resolved.nullable && chance(0.1)) return null;
    if (depth > maxDepth) return chance(0.5) ? null : {};
    return shape(resolved.shape, resolved.type?.id, direction, depth);
  };
  const shape = (row: ShapeRow, self: string | undefined, direction: "request" | "response", depth: number): unknown => {
    switch (row.k) {
      case "object": {
        if (row.discriminator && chance(0.6)) {
          const keys = Object.keys(row.discriminator.mapping);
          const key = pick(keys);
          const target = row.discriminator.mapping[key]!;
          if (target !== self) {
            const inner = gen({ ref: target }, direction, depth + 1);
            if (inner && typeof inner === "object" && !Array.isArray(inner)) (inner as Record<string, unknown>)[row.discriminator.property] = key;
            return inner;
          }
        }
        const out: Record<string, unknown> = {};
        for (const field of row.fields) {
          const keep = field.required ? chance(0.95) : chance(0.45);
          if (keep) out[field.wire] = gen(field.type, direction, depth + 1);
        }
        for (const name of row.requiredUndeclared ?? []) if (chance(0.9)) out[name] = junk(depth + 1);
        if (row.requiredOneOf?.length && chance(0.9)) for (const name of pick(row.requiredOneOf)) out[name] ??= junk(depth + 1);
        if (row.extra === "closed" ? chance(0.08) : chance(0.2)) out[pick(["extra", "zzz", "meta_1"])] = typeof row.extra === "object" ? gen(row.extra.values, direction, depth + 1) : junk(depth + 1);
        return out;
      }
      case "map": {
        const out: Record<string, unknown> = {};
        for (let i = int(0, 3); i > 0; i -= 1) out[row.keyEnum && chance(0.8) ? pick(row.keyEnum) : pick(WORDS) || "k"] = gen(row.values, direction, depth + 1);
        return out;
      }
      case "array": {
        const min = row.minItems ?? 0;
        const max = Math.min(row.maxItems ?? 3, min + 3);
        const length = chance(0.9) ? int(min, Math.max(min, max)) : int(0, 5);
        const items = Array.from({ length }, () => gen(row.items, direction, depth + 1));
        if (row.uniqueItems && items.length && chance(0.1)) items.push(items[0]);
        return items;
      }
      case "tuple":
        return [...row.prefix.map((use) => gen(use, direction, depth + 1)), ...(row.rest && chance(0.3) ? [gen(row.rest, direction, depth + 1)] : [])];
      case "enum":
        return chance(0.9) && row.values.length ? pick(row.values) : row.base === "string" ? pick(WORDS) : int(-3, 99);
      case "union": {
        if (row.discriminator && chance(0.7)) {
          const key = pick(Object.keys(row.discriminator.mapping));
          const inner = gen({ ref: row.discriminator.mapping[key]! }, direction, depth + 1);
          if (inner && typeof inner === "object" && !Array.isArray(inner)) (inner as Record<string, unknown>)[row.discriminator.property] = key;
          return inner;
        }
        return row.variants.length ? gen(pick(row.variants), direction, depth + 1) : junk(depth);
      }
      case "scalar":
        return scalar(row.scalar, direction);
      case "alias":
        return gen(row.target, direction, depth + 1);
    }
  };
  return { value: (use, direction) => gen(use, direction, 0) };
}
