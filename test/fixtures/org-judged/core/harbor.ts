// Shared inputs of the org-judged-core tests: the synthetic Harbor fleet (a TypeScript-style node SDK, a Python SDK
// and an opaque one), its spec and docs, an inventory that reads the three folders in place, and precision tables.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrecisionTable } from "../../../../src/findings/index.js";
import type { OrgFactsReport } from "../../../../src/org/report/facts.js";
import { DEFAULT_JUDGED_BUDGET, type JudgedOptions } from "../../../../src/org/judged/types.js";
import type { OrgInventory, OrgSurface } from "../../../../src/org/types.js";
import { createRuntimeContext, type RuntimeContext } from "../../../../src/runtime/index.js";

export const CORE = import.meta.dirname;
export const SPEC = join(CORE, "spec/harbor.yaml");
export const DOCS = join(CORE, "docs");
export const SDK = { node: join(CORE, "sdks/node"), python: join(CORE, "sdks/python"), opaque: join(CORE, "sdks/opaque") } as const;

/** A runtime with no ambient environment, a fixed clock and its own cache folder. */
export function testRuntime(): RuntimeContext {
  return createRuntimeContext({ processEnv: {}, cacheDir: mkdtempSync(join(tmpdir(), "lockstep-judged-core-")), now: () => new Date("2026-12-06T12:00:00Z") });
}

function surface(label: string, language: string): OrgSurface {
  return {
    id: `local/${label}`,
    kind: "sdk",
    language,
    repo: { host: "github.com", owner: "", name: label, sha: "", defaultBranch: "" },
    dir: "",
    otherPackages: [],
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    archived: false,
    pushedAt: "",
    description: "",
    manifests: [],
  };
}

/** One family with the given labels of SDK (node, python, opaque), read from the fixture folders in place. */
/** run.ts LocalSource, written out so this helper does not depend on the pipeline module. */
export interface FixtureSource {
  root: string;
  label: string;
  shown: string;
}

export function harborFleet(labels: ReadonlyArray<keyof typeof SDK> = ["node", "python", "opaque"]): { inventory: OrgInventory; sources: Map<string, FixtureSource> } {
  const language = { node: "javascript", python: "python", opaque: "javascript" } as const;
  const surfaces = labels.map((label) => surface(label, language[label]));
  const inventory: OrgInventory = {
    schema: "lockstep.inventory/v1",
    org: "harbor",
    logins: [],
    input: { kind: "org", login: "harbor" },
    scannedAt: "2026-12-06T12:00:00.000Z",
    apis: [{ id: "", name: "harbor", specs: [], surfaces }],
    skipped: [],
    limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, wallMs: 0, offline: true, complete: true },
  };
  return { inventory, sources: new Map(labels.map((label) => [`local/${label}`, { root: SDK[label], label, shown: SDK[label] }])) };
}

/** Every producer kind the reader adapter writes, at 150 of 150 defects in the weakest class: every class pools it. */
export function passingTable(): PrecisionTable {
  const kinds = ["missing-in-sdk", "verb-drift", "path-drift", "prefix-drift", "sdk-only", "undocumented", "param-drift", "deprecated-still-shipped"];
  return {
    schema: "lockstep.precision/v1",
    corpusHash: "sha256:synthetic",
    date: "2026-12-01",
    cells: kinds.map((kind) => ({ kind, evidenceClass: "inferred" as const, n: 150, defect: 150, trueNotDefect: 0, false: 0, lowerBound: 0.975 })),
  };
}

export function emptyTable(): PrecisionTable {
  return { schema: "lockstep.precision/v1", corpusHash: "sha256:empty", date: "2026-12-01", cells: [] };
}

export function judgedOptions(extra: Partial<JudgedOptions> = {}): JudgedOptions {
  return { spec: [SPEC], docs: DOCS, prove: false, budget: { ...DEFAULT_JUDGED_BUDGET }, precision: passingTable(), ...extra };
}

/** judgeInventory does not read the facts report; the tests pass an empty one. */
export const NO_FACTS_REPORT = {} as unknown as OrgFactsReport;

/** The Harbor family read once, with the spec reference (and the docs when asked), as the pipeline would hand a probe. */
export async function harborContext(options: { docs?: boolean; labels?: ReadonlyArray<keyof typeof SDK> } = {}): Promise<{
  context: import("../../../../src/org/judged/probes.js").ProbeContext;
  reads: Map<string, import("../../../../src/org/judged/sources/reader.js").SurfaceRead>;
  reference: import("../../../../src/org/judged/reference.js").FamilyReference;
}> {
  const { readSdkIsolated } = await import("../../../../src/read/isolate.js");
  const { inputsOf } = await import("../../../../src/read/inputs.js");
  const { chooseReference } = await import("../../../../src/org/judged/reference.js");
  const { loadDocsReference } = await import("../../../../src/org/judged/sources/docs.js");
  const runtime = testRuntime();
  const labels = options.labels ?? ["node", "python", "opaque"];
  const { inventory } = harborFleet(labels);
  const family = inventory.apis[0]!;
  const reads = new Map<string, import("../../../../src/org/judged/sources/reader.js").SurfaceRead>();
  for (const label of labels) {
    const result = await readSdkIsolated(SDK[label], { label });
    reads.set(`local/${label}`, { ...result, surface: `local/${label}`, root: SDK[label], answerKeys: (await inputsOf(SDK[label])).answerKeys, viewId: `sdk:${label}`, label, shownSource: SDK[label] });
  }
  const judged = judgedOptions(options.docs ? {} : { docs: undefined });
  const docs = options.docs ? await loadDocsReference(family, { options: judged, runtime }) : undefined;
  const choice = await chooseReference(family, { reads, options: judged, runtime, ...(docs ? { docs } : {}) });
  const context = { runtime, inventory, family, facts: { facts: [], notCompared: [] }, reads, reference: choice.reference!, ...(docs ? { docs } : {}), options: judged, deadline: Date.now() + 60_000 };
  return { context, reads, reference: choice.reference! };
}
