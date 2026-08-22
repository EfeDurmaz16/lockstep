import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { measureDeclared } from "../../dist/src/richness.js";

const out = process.argv[2];
const ids = process.argv.slice(3);
if (!out || !ids.length) {
  process.stderr.write("usage: node experiments/polish/run-shard.mjs <out.json> id [id...]\n");
  process.exit(2);
}
const rows = measureDeclared(process.cwd(), ids);
mkdirSync(dirname(resolve(out)), { recursive: true });
writeFileSync(resolve(out), `${JSON.stringify(rows, null, 2)}\n`);
process.stdout.write(`wrote ${rows.length} rows to ${out}\n`);
