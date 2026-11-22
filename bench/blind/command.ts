// bench blind build|ingest. build: bundles for the judged rows, the Lockstep kit of an exemplar's own
// API on one side and the exemplar on the other. ingest: a panel result file back to judged records.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { applyHostFile, prepareExemplar } from "../calibrate/exemplars.js";
import { exemplarEntry } from "../core/exemplars.js";
import { dataPath } from "../core/paths.js";
import { allRows } from "../core/rubric.js";
import { resolveSubject } from "../core/subject.js";
import type { BenchEnv, CriterionId, Subject } from "../core/types.js";
import { buildBundles, NOT_BLIND, ROW_MATERIAL } from "./bundle.js";
import { ingestPanel, writeJudged } from "./ingest.js";

export const BLIND_USAGE = `  blind build [--row id]... [--exemplar id] [--kit spec] [--out dir]
                                     bundles for the judged rows: a Lockstep kit and a gold exemplar of the
                                     same API, sides a and b by coin toss; the key is written apart. A row
                                     whose side cannot be built is skipped with its reason (manifest.json)
  blind ingest --result panel.json --key key.json [--write]
                                     the panel's answers back to bench/data/judged records (--write)`;

/** The gold exemplar a judged row is compared with, by area. */
const EXEMPLAR_FOR: Record<string, string> = { "cold-start": "openai-node", mcp: "sentry-mcp", "ts-sdk": "openai-node", docs: "openai-node" };

async function exemplarSubject(id: string, env: BenchEnv): Promise<Subject> {
  const path = dataPath(`exemplars/${id}/host.json`, env.repoRoot);
  const host = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  const prepared = await prepareExemplar(host);
  if (prepared) throw new Error(prepared);
  return applyHostFile(await resolveSubject({ kind: "exemplar", exemplar: id }, env), host, env.repoRoot, id);
}

export const MANIFEST_SCHEMA = "bench.blind-manifest/v1";

/** What one build did with every row it was asked for: a bundle, or a skip with its reason. Never neither. */
export interface BlindManifest {
  schema: typeof MANIFEST_SCHEMA;
  commit: string;
  builtAt: string;
  /** The rows asked for (all judged rows when none was named). */
  rows: CriterionId[];
  bundles: Array<{ row: CriterionId; id: string; exemplar: string; dir: string; sha256: string }>;
  skipped: Array<{ row: CriterionId; why: string }>;
}

export interface BlindBuildOptions {
  rows: CriterionId[];
  exemplar?: string;
  kit?: string;
  out?: string;
  /** For tests: how the two sides are resolved (default: generate the kit, load the pinned exemplar). */
  resolve?: { kit(specId: string): Promise<Subject>; exemplar(id: string): Promise<Subject> };
}

/** An error as one line a skip reason can carry. */
function oneLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 2).join(" ").slice(0, 300);
}

/**
 * Bundles for the judged rows. A row with no blind comparison, or whose side cannot be built (the kit
 * does not generate, the exemplar does not load, the material cannot be read), is skipped with its
 * reason: printed, and listed in <out>/manifest.json. The build exits 0 when every row asked for has a
 * bundle or a skip reason; a row that is not in the rubric is a usage error.
 */
export async function blindBuild(options: BlindBuildOptions, env: BenchEnv, write: (line: string) => void): Promise<number> {
  const judged = allRows().filter((row) => row.mode === "judged").map((row) => row.id as CriterionId);
  const rows = options.rows.length ? [...new Set(options.rows)] : judged;
  const known = new Set(allRows().map((row) => row.id as string));
  const strangers = rows.filter((row) => !known.has(row));
  if (strangers.length) throw new Error(`${strangers.join(", ")} is not a rubric row`);
  const outDir = resolve(options.out ?? join(env.cacheDir, "blind", new Date().toISOString().replace(/[:.]/g, "-")));
  mkdirSync(outDir, { recursive: true });
  const manifest: BlindManifest = { schema: MANIFEST_SCHEMA, commit: env.commit, builtAt: new Date().toISOString(), rows, bundles: [], skipped: [] };
  const skip = (row: CriterionId, why: string): void => {
    manifest.skipped.push({ row, why });
    write(`skip ${row}: ${why}\n`);
  };
  const resolveKit = options.resolve?.kit ?? ((specId: string) => resolveSubject({ kind: "kit", specId }, env));
  const resolveExemplar = options.resolve?.exemplar ?? ((id: string) => exemplarSubject(id, env));
  const groups = new Map<string, CriterionId[]>();
  for (const row of rows) {
    if (!ROW_MATERIAL[row]) {
      skip(row, NOT_BLIND[row] ?? (judged.includes(row) ? "no blind material is defined for this row yet" : "a machine row: bench judges it, no panel"));
      continue;
    }
    const exemplar = options.exemplar ?? EXEMPLAR_FOR[row.split("/")[0]!];
    if (!exemplar) {
      skip(row, "no gold exemplar is named for this row's area: pass --exemplar");
      continue;
    }
    groups.set(exemplar, [...(groups.get(exemplar) ?? []), row]);
  }
  for (const [exemplarId, group] of groups) {
    const skipGroup = (why: string): void => group.forEach((row) => skip(row, why));
    let version: string;
    let kit: string | undefined;
    try {
      const entry = exemplarEntry(exemplarId, env.repoRoot);
      version = entry.source.version;
      kit = options.kit ?? entry.spec;
    } catch (error) {
      skipGroup(`exemplar ${exemplarId} is not in the lock: ${oneLine(error)}`);
      continue;
    }
    if (!kit) {
      skipGroup(`exemplar ${exemplarId} pins no spec to build the Lockstep side from: pass --kit`);
      continue;
    }
    // Each side on its own, so the skip reason names the side that could not be built.
    const [subject, exemplar] = await Promise.allSettled([resolveKit(kit), resolveExemplar(exemplarId)]);
    if (subject.status === "rejected") {
      skipGroup(`the Lockstep side cannot be built (kit ${kit}): ${oneLine(subject.reason)}`);
      continue;
    }
    if (exemplar.status === "rejected") {
      skipGroup(`the exemplar side cannot be built (${exemplarId}@${version}): ${oneLine(exemplar.reason)}`);
      continue;
    }
    const result = await buildBundles({ rows: group, subject: subject.value, exemplar: exemplar.value, subjectLabel: `kit ${kit}`, exemplarLabel: `exemplar ${exemplarId}@${version}`, outDir: join(outDir, exemplarId), env });
    for (const bundle of result.bundles) {
      manifest.bundles.push({ row: bundle.row, id: bundle.id, exemplar: exemplarId, dir: join(exemplarId, bundle.dir), sha256: bundle.sha256 });
      write(`bundle ${bundle.row} ${bundle.id} sha256 ${bundle.sha256.slice(0, 16)}\n`);
    }
    for (const entry of result.skipped) skip(entry.row, entry.why);
    if (result.bundles.length) write(`key ${result.keyFile} (keep it from the panel; hand over ${join(outDir, exemplarId, "bundles")})\n`);
  }
  const unaccounted = rows.filter((row) => !manifest.bundles.some((bundle) => bundle.row === row) && !manifest.skipped.some((entry) => entry.row === row));
  if (unaccounted.length) throw new Error(`blind build lost ${unaccounted.join(", ")}: neither a bundle nor a skip reason`);
  const manifestFile = join(outDir, "manifest.json");
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  write(`${manifest.bundles.length} bundles, ${manifest.skipped.length} skipped of ${rows.length} rows in ${outDir}\n`);
  write(`manifest ${manifestFile} (not for the panel: it names the exemplars)\n`);
  return 0;
}

export function blindIngest(options: { result: string; key: string; write: boolean }, env: BenchEnv, write: (line: string) => void): number {
  const rows = ingestPanel(resolve(options.result), resolve(options.key));
  for (const row of rows) write(`${row.row} ${row.status}${row.exemplar ? ` (exemplar ${row.exemplar})` : ""}: ${row.note}\n`);
  const judged = rows.filter((row) => row.record).length;
  write(`${judged} of ${rows.length} rows judged${rows.length - judged ? `, ${rows.length - judged} stay unknown` : ""}\n`);
  if (options.write) {
    const paths = writeJudged(rows, join(env.repoRoot, "bench", "data"));
    for (const path of paths) write(`wrote ${path}\n`);
  }
  return 0;
}
