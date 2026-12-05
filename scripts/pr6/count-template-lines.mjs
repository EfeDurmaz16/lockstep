#!/usr/bin/env node
// PR 6 baseline (design-pr6 6.1 S0.0): how many runtime lines the three SDKs hold in template strings today.
// A line counts once when any template literal spans it. Also prints the `${...}` span count per file.
//
// node scripts/pr6/count-template-lines.mjs [--json]
// Not shipped.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scanTemplates, TEMPLATE_FILES } from "./lib/templates.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const rows = Object.entries(TEMPLATE_FILES).map(([language, file]) => {
  const scan = scanTemplates(root, file);
  return { language, file, lines: scan.lines, templateLines: scan.templateLines, templates: scan.templates, interpolations: scan.spans.length };
});
const total = rows.reduce((sum, row) => ({ lines: sum.lines + row.lines, templateLines: sum.templateLines + row.templateLines, interpolations: sum.interpolations + row.interpolations }), { lines: 0, templateLines: 0, interpolations: 0 });
if (process.argv.includes("--json")) {
  process.stdout.write(`${JSON.stringify({ schema: "pr6.template-lines/1", rows, total }, null, 2)}\n`);
} else {
  for (const row of rows) process.stdout.write(`${row.language.padEnd(7)} ${row.file.padEnd(32)} ${String(row.lines).padStart(5)} lines, ${String(row.templateLines).padStart(5)} in templates, ${row.interpolations} interpolations\n`);
  process.stdout.write(`total   ${"".padEnd(32)} ${String(total.lines).padStart(5)} lines, ${String(total.templateLines).padStart(5)} in templates, ${total.interpolations} interpolations\n`);
}
