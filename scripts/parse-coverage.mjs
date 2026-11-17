#!/usr/bin/env node
// Parser coverage over real specs: for every file, operations the raw document declares,
// operations the IR keeps, and omissions. The count must add up: declared = kept + omitted.
//
//   pnpm build && node scripts/parse-coverage.mjs <spec-or-dir>... [--dist <dist dir>] [--json]
//
// --dist points at another build (for a before/after table). Exits 1 when a spec fails to
// parse or its count does not add up.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv.splice(at, 2)[1];
};
const dist = resolve(flag("--dist") ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist"));
const json = argv.includes("--json");
const inputs = argv.filter((value) => !value.startsWith("--"));
if (!inputs.length) {
  process.stderr.write("usage: node scripts/parse-coverage.mjs <spec-or-dir>... [--dist <dist dir>] [--json]\n");
  process.exit(2);
}

const { parseOpenApi } = await import(pathToFileURL(join(dist, "src", "parse.js")).href);
const { parse: parseYaml } = await import("yaml");

const SPEC_FILE = /\.(json|ya?ml|spec)$/i;
const files = inputs.flatMap((input) => {
  const abs = resolve(input);
  if (!statSync(abs).isDirectory()) return [abs];
  return readdirSync(abs).filter((name) => SPEC_FILE.test(name)).sort().map((name) => join(abs, name));
});

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Operations the document declares, counted without the parser. Path items behind a $ref are followed one hop inside the document. */
function declaredOperations(doc) {
  let count = 0;
  for (const raw of Object.values(isRecord(doc.paths) ? doc.paths : {})) {
    let item = raw;
    if (isRecord(item) && typeof item.$ref === "string" && item.$ref.startsWith("#/")) {
      item = item.$ref.slice(2).split("/").reduce((cur, part) => (isRecord(cur) ? cur[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined), doc);
    }
    if (!isRecord(item) || typeof item.$ref === "string") continue;
    count += METHODS.filter((method) => item[method] !== undefined).length;
    count += isRecord(item.additionalOperations) ? Object.keys(item.additionalOperations).length : 0;
  }
  return count;
}

const rows = [];
for (const file of files) {
  const name = basename(file).replace(SPEC_FILE, "");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    rows.push({ name, status: "unreadable", error: String(error.message ?? error).slice(0, 120) });
    continue;
  }
  let declared;
  try {
    const doc = text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
    if (!isRecord(doc) || (typeof doc.openapi !== "string" && typeof doc.swagger !== "string")) continue;
    declared = declaredOperations(doc);
  } catch {
    continue;
  }
  try {
    const ir = parseOpenApi(file, text);
    const kept = ir.resources.reduce((sum, resource) => sum + resource.operations.length, 0);
    const omitted = (ir.omitted ?? []).filter((row) => row.method).length;
    const reduced = ir.degraded ?? [];
    const total = (severity) => reduced.filter((row) => row.severity === severity).reduce((sum, row) => sum + (row.count ?? 1), 0);
    rows.push({
      name,
      status: kept + omitted === declared ? "ok" : "MISCOUNT",
      declared,
      kept,
      omitted,
      degraded: total("degraded"),
      info: total("info"),
    });
  } catch (error) {
    rows.push({ name, status: "PARSE ERROR", declared, error: String(error.message ?? error).slice(0, 120) });
  }
}

if (json) {
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
} else {
  process.stdout.write("| Spec | Declared | Kept | Omitted | Degraded | Info | Status |\n| --- | ---: | ---: | ---: | ---: | ---: | --- |\n");
  for (const row of rows) {
    process.stdout.write(`| ${row.name} | ${row.declared ?? ""} | ${row.kept ?? ""} | ${row.omitted ?? ""} | ${row.degraded ?? ""} | ${row.info ?? ""} | ${row.status}${row.error ? `: ${row.error}` : ""} |\n`);
  }
  const ok = rows.filter((row) => row.status === "ok");
  const sum = (key) => ok.reduce((total, row) => total + (row[key] ?? 0), 0);
  process.stdout.write(`\n${rows.length} specs: ${ok.length} parse and add up, ${rows.length - ok.length} do not. Operations: ${sum("declared")} declared, ${sum("kept")} kept, ${sum("omitted")} omitted.\n`);
}
process.exit(rows.every((row) => row.status === "ok") ? 0 : 1);
