// bench blind build|ingest. build: bundles for the judged rows, the Lockstep kit of an exemplar's own
// API on one side and the exemplar on the other. ingest: a panel result file back to judged records.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { applyHostFile, prepareExemplar } from "../calibrate/exemplars.js";
import { exemplarEntry } from "../core/exemplars.js";
import { dataPath } from "../core/paths.js";
import { allRows } from "../core/rubric.js";
import { resolveSubject } from "../core/subject.js";
import type { BenchEnv, CriterionId, Subject } from "../core/types.js";
import { buildBundles, NOT_BLIND, ROW_MATERIAL } from "./bundle.js";
import { ingestPanel, writeJudged } from "./ingest.js";
import { existsSync, readFileSync } from "node:fs";

export const BLIND_USAGE = `  blind build [--row id]... [--exemplar id] [--kit spec] [--out dir]
                                     bundles for the judged rows: a Lockstep kit and a gold exemplar of the
                                     same API, sides a and b by coin toss; the key is written apart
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

export async function blindBuild(options: { rows: CriterionId[]; exemplar?: string; kit?: string; out?: string }, env: BenchEnv, write: (line: string) => void): Promise<number> {
  const judged = allRows().filter((row) => row.mode === "judged").map((row) => row.id as CriterionId);
  const rows = options.rows.length ? options.rows : judged;
  const outDir = resolve(options.out ?? join(env.cacheDir, "blind", new Date().toISOString().replace(/[:.]/g, "-")));
  mkdirSync(outDir, { recursive: true });
  const groups = new Map<string, CriterionId[]>();
  for (const row of rows) {
    if (!ROW_MATERIAL[row]) {
      write(`skip ${row}: ${NOT_BLIND[row] ?? (judged.includes(row) ? "no blind material is defined for this row yet" : "not a judged row")}\n`);
      continue;
    }
    const exemplar = options.exemplar ?? EXEMPLAR_FOR[row.split("/")[0]!];
    if (!exemplar) throw new Error(`no gold exemplar for ${row}: pass --exemplar`);
    groups.set(exemplar, [...(groups.get(exemplar) ?? []), row]);
  }
  let built = 0;
  for (const [exemplarId, group] of groups) {
    const entry = exemplarEntry(exemplarId, env.repoRoot);
    const kit = options.kit ?? entry.spec;
    if (!kit) throw new Error(`exemplar ${exemplarId} pins no spec: pass --kit`);
    const [subject, exemplar] = await Promise.all([resolveSubject({ kind: "kit", specId: kit }, env), exemplarSubject(exemplarId, env)]);
    const result = await buildBundles({ rows: group, subject, exemplar, subjectLabel: `kit ${kit}`, exemplarLabel: `exemplar ${exemplarId}@${entry.source.version}`, outDir: join(outDir, exemplarId), env });
    for (const bundle of result.bundles) write(`bundle ${bundle.row} ${bundle.id} sha256 ${bundle.sha256.slice(0, 16)}\n`);
    for (const skip of result.skipped) write(`skip ${skip.row}: ${skip.why}\n`);
    write(`key ${result.keyFile} (keep it from the panel; hand over ${join(outDir, exemplarId, "bundles")})\n`);
    built += result.bundles.length;
  }
  write(`${built} bundles in ${outDir}\n`);
  return 0;
}

export function blindIngest(options: { result: string; key: string; write: boolean }, env: BenchEnv, write: (line: string) => void): number {
  const rows = ingestPanel(resolve(options.result), resolve(options.key));
  for (const row of rows) write(`${row.row} ${row.status} (exemplar ${row.exemplar}): ${row.note}\n`);
  if (options.write) {
    const paths = writeJudged(rows, join(env.repoRoot, "bench", "data"));
    for (const path of paths) write(`wrote ${path}\n`);
  }
  return 0;
}
