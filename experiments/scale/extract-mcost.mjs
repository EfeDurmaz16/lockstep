#!/usr/bin/env node
/** MCOST table from an s1-shaped JSON. Generate vs check from timings + wall. */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const src = process.argv[2] ?? join(ROOT, "experiments/scale/s1.json");
const doc = JSON.parse(readFileSync(src, "utf8"));
const rows = (doc.rows ?? []).map((row) => {
  const parse = row.timings?.parse_ms ?? null;
  const generate = row.timings?.generate_ms ?? null;
  const wall = row.scale?.wall_ms ?? null;
  const check =
    wall != null && parse != null && generate != null ? Math.max(0, wall - parse - generate) : null;
  return {
    id: row.id,
    ops: row.operation_count ?? null,
    claims_status: row.claims_status,
    parse_ms: parse,
    generate_ms: generate,
    check_ms: check,
    wall_ms: wall,
    peak_rss_bytes: row.scale?.peak_rss_bytes ?? null,
  };
});
rows.sort((a, b) => (a.ops ?? 0) - (b.ops ?? 0));
writeFileSync(join(ROOT, "experiments/scale/mcost.json"), `${JSON.stringify({ source: src, rows }, null, 2)}\n`);
process.stdout.write("id\tops\tgen_ms\tcheck_ms\twall_ms\trss_mb\tstatus\n");
for (const row of rows) {
  const rss = row.peak_rss_bytes == null ? "" : (row.peak_rss_bytes / 1_000_000).toFixed(0);
  process.stdout.write(
    `${row.id}\t${row.ops}\t${row.generate_ms}\t${row.check_ms}\t${row.wall_ms}\t${rss}\t${row.claims_status}\n`,
  );
}
