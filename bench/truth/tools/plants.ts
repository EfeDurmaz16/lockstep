// Live drift-matrix plants: the drift-matrix criteria re-plant the regrade's plants on the build under
// test in every merge and nightly run, so truth reads their verdicts from the same bench run and
// plants nothing twice (no added wall time). Each reader turns one criterion's verdict into "this
// plant was reported: yes or no" with the criterion's own kill rule.
//
// A reader returns a plant only when the verdict says so without a guess. A verdict that is unknown,
// a line that does not parse or a count that does not add up gives nothing, and the caller keeps the
// recorded output for that plant with a note. Never a default of caught or missed.
//
// The status and text readers know one version of their criterion (what its fail means, how its
// lines read). A criterion at another version is not read: the plant keeps its recorded output until
// the reader is brought up to date, or until the criterion emits evidence data { plant, caught },
// which is read at any version.
import type { EvidenceRef, Verdict } from "../../core/types.js";

/** plant id (a wire/drift-matrix/plants case) to reported or not. */
export type PlantVerdicts = Map<string, boolean>;

export interface PlantSource {
  criterion: Verdict["criterion"];
  /** The plants this criterion measures (empty: whatever its evidence data names). */
  plants: readonly string[];
  /** The criterion version read() was written for; absent when read() takes evidence data only. */
  version?: number;
  read(verdict: Verdict): PlantVerdicts;
}

/** The form DM-01 and DM-02 emit: evidence data { plant, caught }. Preferred wherever a criterion has it. */
export function fromEvidenceData(verdict: Verdict): PlantVerdicts {
  const out: PlantVerdicts = new Map();
  for (const item of verdict.evidence ?? []) {
    const data = item.data as { plant?: unknown; caught?: unknown } | undefined;
    if (typeof data?.plant === "string" && typeof data.caught === "boolean") out.set(data.plant, data.caught);
  }
  return out;
}

/**
 * A criterion that plants exactly one drift and passes when a command reports it, fails when none
 * does (DM-04, DM-05, DM-08, DM-09: each has no other way to fail). unknown measured nothing.
 */
function onePlant(criterion: Verdict["criterion"], plant: string, version = 1): PlantSource {
  return {
    criterion,
    plants: [plant],
    version,
    read: (verdict) => (verdict.status === "pass" || verdict.status === "fail" ? new Map([[plant, verdict.status === "pass"]]) : new Map()),
  };
}

const summaries = (verdict: Verdict): string[] => (verdict.evidence ?? []).map((item: EvidenceRef) => item.summary);

/** DM-06 writes one line per plant: "<what> (<page>): exit <n>, reported" or "..., not reported". */
const DOCS_API_PAGES: Record<string, string> = { "items.md": "docs-api-removed", "order.md": "docs-api-renamed", "health.md": "docs-api-auth" };

function docsApi(verdict: Verdict): PlantVerdicts {
  const out: PlantVerdicts = new Map();
  if (verdict.status !== "pass" && verdict.status !== "fail") return out;
  for (const line of summaries(verdict)) {
    const match = /\(([\w.-]+\.md)\): exit (?:\d+|null|-), (not reported|reported)$/.exec(line);
    const plant = match ? DOCS_API_PAGES[match[1]!] : undefined;
    if (plant) out.set(plant, match![2] === "reported");
  }
  return out;
}

/** DM-07 names its five plants D1 to D5 and writes "<n> of 5 plants reported (<the missed ids, or none missed>)". */
const DOCS_SDK_IDS: Record<string, string> = { D1: "docs-sdk-method", D2: "docs-sdk-field", D3: "docs-sdk-argument", D4: "docs-spec-enum", D5: "docs-spec-json-field" };

function docsSdk(verdict: Verdict): PlantVerdicts {
  const out: PlantVerdicts = new Map();
  if (verdict.status !== "pass" && verdict.status !== "fail") return out;
  for (const line of summaries(verdict)) {
    const match = /^(\d) of 5 plants reported \(([^)]*)\)/.exec(line);
    if (!match) continue;
    const missed = match[2] === "none missed" ? [] : match[2]!.split(", ").map((id) => /^(D[1-5])\b/.exec(id)?.[1]);
    // The count and the list must agree, or the line is not the one this reader knows.
    if (missed.some((id) => !id) || new Set(missed).size !== missed.length || 5 - missed.length !== Number(match[1])) return new Map();
    for (const [id, plant] of Object.entries(DOCS_SDK_IDS)) out.set(plant, !missed.includes(id));
  }
  return out;
}

/**
 * Per cell of the matrix, the criteria that re-measure its plants. A cell not named here (the
 * published-against-generated pair: no command compares a published package with the generated tree,
 * so nothing plants it) has no live source.
 */
export const PLANT_SOURCES: Record<string, readonly PlantSource[]> = {
  "spec-vs-api": [{ criterion: "drift-matrix/DM-01", plants: [], read: fromEvidenceData }],
  "spec-vs-kit": [{ criterion: "drift-matrix/DM-02", plants: [], read: fromEvidenceData }],
  "spec-vs-hand-sdk": [onePlant("drift-matrix/DM-04", "hand-dts-lacks-phone")],
  "sdk-vs-sdk": [onePlant("drift-matrix/DM-05", "sdk-created-vs-created-at")],
  "docs-vs-api": [{ criterion: "drift-matrix/DM-06", plants: Object.values(DOCS_API_PAGES), version: 1, read: docsApi }],
  "docs-vs-sdk": [{ criterion: "drift-matrix/DM-07", plants: ["docs-sdk-method", "docs-sdk-field", "docs-sdk-argument"], version: 1, read: docsSdk }],
  "docs-vs-spec": [{ criterion: "drift-matrix/DM-07", plants: ["docs-spec-enum", "docs-spec-json-field"], version: 1, read: docsSdk }],
  // DM-08 and DM-09 v2 plant the same drift in the kit runtime PR 7 compiles into every kit; pass still means reported.
  "cli-vs-sdk": [onePlant("drift-matrix/DM-08", "cli-drops-carrier-unsampled", 2)],
  "mcp-vs-sdk": [onePlant("drift-matrix/DM-09", "mcp-drops-email", 2)],
};

export interface CellReading {
  /** The plants of the cell a criterion measured in this run. */
  measured: PlantVerdicts;
  /** Why the others were not measured, for the score's note. */
  why: string;
}

/**
 * What this bench run's verdicts say about the plants of one cell. Evidence data { plant, caught }
 * wins over the text readers, so a criterion that starts to emit it is read that way with no change here.
 */
export function readCell(cell: string, plantIds: readonly string[], verdicts: ReadonlyArray<Verdict> | undefined): CellReading {
  const measured: PlantVerdicts = new Map();
  const why: string[] = [];
  const wanted = new Set(plantIds);
  for (const source of PLANT_SOURCES[cell] ?? []) {
    const verdict = verdicts?.find((entry) => entry.criterion === source.criterion);
    if (!verdict) {
      why.push(`${source.criterion} did not run in this bench run`);
      continue;
    }
    const data = fromEvidenceData(verdict);
    if (!data.size && source.version !== undefined && verdict.version !== source.version) {
      why.push(`${source.criterion} is at version ${verdict.version}, and truth reads version ${source.version} of it (bench/truth/tools/plants.ts)`);
      continue;
    }
    const read = data.size ? data : source.read(verdict);
    let hits = 0;
    for (const [plant, caught] of read) {
      if (!wanted.has(plant) || (source.plants.length && !source.plants.includes(plant))) continue;
      measured.set(plant, caught);
      hits += 1;
    }
    if (!hits) why.push(`${source.criterion} did not measure this plant in this run (${verdict.status})`);
    else if (hits < plantIds.length) why.push(`${source.criterion} measures ${hits} of the ${plantIds.length} plants of this cell; no criterion re-plants the others`);
  }
  return { measured, why: why.join("; ") || "no criterion re-plants this plant" };
}
