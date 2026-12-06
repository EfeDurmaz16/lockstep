// Docs truth (design-pr9.md 7.2 G9-06, G9-07, G9-09, G9-12, G9-14): the 10-site lock, the Harbor
// docs plants and the 368 labeled Jotform samples. This file reads the label files, turns each plant
// into a bench Mutation (so a plant that changes nothing throws, PR 1 rule DM-13) and scores what
// docs-check reported. It runs no command and fetches nothing.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceInFile, type Mutation } from "../../core/mutation.js";

export const DOCS_SITES_LOCK = "corpus/docs-sites.lock.json";
export const DOCS_PLANTS = "plants/docs/plants.json";
export const JOTFORM_SAMPLES = "labels/wire/fleet/jotform-samples.json";

export interface DocsSite {
  id: string;
  url: string;
  platform: string | null;
  snapshot: { state: "pending" | "taken"; date: string | null; pages: number | null; archiveSha256: string | null; path: string | null };
}
export interface PlantMutation {
  kind: "replaceInFile";
  file: string;
  find: string;
  replace: string;
  describe: string;
}
export interface DocsPlant {
  id: string;
  kind: string;
  language: string;
  tier: "executed" | "static";
  page: string;
  mutation: PlantMutation;
  expect: { kind: string; operationBefore: string; blame: string };
}
export interface DocsControl {
  id: string;
  language: string;
  page: string;
  mutation: PlantMutation | null;
}
export interface JotformSample {
  id: string;
  template: string;
  language: string;
  broken: boolean;
}

function readJson<T>(path: string): T | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined;
}

/** dataDir is bench/data. */
export function readDocsSites(dataDir: string): { sites: DocsSite[] } | undefined {
  return readJson(join(dataDir, DOCS_SITES_LOCK));
}
export function readDocsPlants(dataDir: string): { spec: string; plants: DocsPlant[]; controls: DocsControl[] } | undefined {
  return readJson(join(dataDir, DOCS_PLANTS));
}
export function readJotformSamples(dataDir: string): { docs: string; samples: JotformSample[] } | undefined {
  return readJson(join(dataDir, JOTFORM_SAMPLES));
}

/** The folder a planted page is copied from: bench/data/plants/docs (page paths are relative to it). */
export function plantsRoot(dataDir: string): string {
  return join(dataDir, "plants", "docs");
}

/** The bench Mutation of one plant or control; applyMutation throws MutationNotApplied when it changes nothing. */
export function mutationOf(entry: { mutation: PlantMutation }): Mutation {
  const { file, find, replace, describe } = entry.mutation;
  return replaceInFile(file, find, replace, describe);
}

/** Sites whose snapshot is not taken: G9-06 and G9-07 cannot run on them. */
export function pendingSites(sites: readonly DocsSite[]): string[] {
  return sites.filter((site) => site.snapshot.state !== "taken" || !site.snapshot.archiveSha256).map((site) => site.id);
}

/** What docs-check reported on one planted page: the finding kinds on the planted block. */
export type PlantOutcome = ReadonlyMap<string, readonly string[] | undefined>;

/** G9-09: plants whose expected kind was reported, per tier; controls with any finding. */
export function scorePlants(plants: readonly DocsPlant[], controls: readonly DocsControl[], outcomes: PlantOutcome): {
  executed: { plants: number; caught: number };
  static: { plants: number; caught: number };
  controls: { controls: number; clean: number };
  missed: string[];
  noisyControls: string[];
} {
  const tier = { executed: { plants: 0, caught: 0 }, static: { plants: 0, caught: 0 } };
  const missed: string[] = [];
  for (const plant of plants) {
    const kinds = outcomes.get(plant.id);
    tier[plant.tier].plants += 1;
    if (kinds?.includes(plant.expect.kind)) tier[plant.tier].caught += 1;
    else missed.push(plant.id);
  }
  const noisyControls = controls.filter((control) => (outcomes.get(control.id) ?? ["no run"]).length > 0).map((control) => control.id);
  return { ...tier, controls: { controls: controls.length, clean: controls.length - noisyControls.length }, missed, noisyControls };
}

/** G9-12: broken samples reported as drift, and not-broken samples reported as drift (false). */
export function scoreJotform(samples: readonly JotformSample[], status: ReadonlyMap<string, string>): { broken: number; found: number; notBroken: number; falseFound: number } {
  const broken = samples.filter((sample) => sample.broken);
  const fine = samples.filter((sample) => !sample.broken);
  return {
    broken: broken.length,
    found: broken.filter((sample) => status.get(sample.id) === "drift").length,
    notBroken: fine.length,
    falseFound: fine.filter((sample) => status.get(sample.id) === "drift").length,
  };
}
