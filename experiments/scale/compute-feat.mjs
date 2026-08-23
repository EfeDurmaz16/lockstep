#!/usr/bin/env node
/** MFEAT rates from declared axes + classified S1. Run after CLASS.md exists. */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const features = JSON.parse(readFileSync(join(ROOT, "experiments/scale/features.json"), "utf8"));
const klass = JSON.parse(readFileSync(join(ROOT, "experiments/scale/CLASS.json"), "utf8"));
const byClass = Object.fromEntries(klass.rows.map((row) => [row.id, row]));

const AXES = [
  "oneof_anyof_response",
  "allof_depth_gt2",
  "multi_security",
  "multipart_form",
  "webhooks_callbacks",
  "recursive_ref",
  "vendor_extension_semantics",
  "status_varies",
  "param_style",
];

function band(ops) {
  if (ops == null) return "unknown";
  if (ops <= 300) return "101-300";
  if (ops <= 600) return "301-600";
  return "601+";
}

function fail(row) {
  return Boolean(byClass[row.id]);
}

function genFail(row) {
  return byClass[row.id]?.column === "generator";
}

function rate(rows, pred) {
  const n = rows.length;
  const fails = rows.filter(pred).length;
  return { n, fails, rate: n ? fails / n : null };
}

const rows = features.rows.filter((row) => !row.error);
const byAxis = {};
for (const axis of AXES) {
  const present = rows.filter((row) => row[axis]);
  const absent = rows.filter((row) => !row[axis]);
  byAxis[axis] = {
    present: { any: rate(present, fail), generator: rate(present, genFail) },
    absent: { any: rate(absent, fail), generator: rate(absent, genFail) },
  };
}

const byBand = {};
for (const name of ["101-300", "301-600", "601+"]) {
  const slice = rows.filter((row) => band(row.ops) === name);
  byBand[name] = { any: rate(slice, fail), generator: rate(slice, genFail) };
}

const out = { byAxis, byBand, inventory_n: rows.length };
writeFileSync(join(ROOT, "experiments/scale/feat-rates.json"), `${JSON.stringify(out, null, 2)}\n`);

function pct(cell) {
  if (!cell.n) return "n/a";
  return `${cell.fails}/${cell.n} (${(100 * cell.rate).toFixed(0)}%)`;
}

process.stdout.write("axis\tpresent any\tpresent gen\tabsent any\tabsent gen\n");
for (const axis of AXES) {
  const a = byAxis[axis];
  process.stdout.write(
    `${axis}\t${pct(a.present.any)}\t${pct(a.present.generator)}\t${pct(a.absent.any)}\t${pct(a.absent.generator)}\n`,
  );
}
process.stdout.write("\nband\tany\tgenerator\n");
for (const name of ["101-300", "301-600", "601+"]) {
  process.stdout.write(`${name}\t${pct(byBand[name].any)}\t${pct(byBand[name].generator)}\n`);
}
