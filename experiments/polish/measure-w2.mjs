import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateSurfaces } from "../../dist/src/generate.js";
import { parseOpenApi } from "../../dist/src/parse.js";
import { measureDocCompleteness } from "../../dist/src/richness.js";
import { DX_SCORING_SET, averageScore, scoreDirectory } from "../../dist/src/dx-score.js";
import { writeGenerated } from "../../dist/src/write.js";

const root = process.cwd();
const mqSpecs = [
  { id: "harbor", path: "examples/harbor/openapi.yaml" },
  { id: "widget", path: "examples/widget/openapi.yaml" },
  { id: "polar-slice", path: "test/fixtures/polar-slice.yaml" },
  { id: "pokeapi-slice", path: "test/fixtures/pokeapi-slice.yaml" },
  { id: "stripe", path: "experiments/corpus/snapshots/stripe.json" },
  { id: "polar", path: "experiments/corpus/snapshots/polar.json" },
  { id: "incident-io", path: "experiments/corpus/snapshots/incident-io.json" },
];

const styles = {
  off: {},
  fullDocs: { fullDocs: true },
  conventionalOrder: { conventionalOrder: true },
  blankLineRhythm: { blankLineRhythm: true },
  all: { fullDocs: true, conventionalOrder: true, blankLineRhythm: true },
};

function mqOf(path, style) {
  const text = readFileSync(resolve(root, path), "utf8");
  const ir = parseOpenApi(path, text);
  const sdk = generateSurfaces(ir, { style }).files["sdk.ts"] ?? "";
  return measureDocCompleteness(sdk);
}

function mdOf(style) {
  const reports = [];
  for (const item of DX_SCORING_SET) {
    const text = readFileSync(resolve(root, item.spec), "utf8");
    const ir = parseOpenApi(item.spec, text);
    const files = generateSurfaces(ir, { style, specText: text }).files;
    const dir = mkdtempSync(join(tmpdir(), `lockstep-w2-${item.id}-`));
    writeGenerated(dir, files);
    reports.push(scoreDirectory(dir, { house: true }));
  }
  return averageScore(reports, "total");
}

function detHarbor(style) {
  const path = resolve(root, "examples/harbor/openapi.yaml");
  const text = readFileSync(path, "utf8");
  const ir = parseOpenApi(path, text);
  const a = generateSurfaces(ir, { style }).files["sdk.ts"];
  const b = generateSurfaces(ir, { style }).files["sdk.ts"];
  return a === b;
}

const out = { mq: {}, md: {}, det: {} };
for (const [name, style] of Object.entries(styles)) {
  process.stderr.write(`measuring ${name}\n`);
  const rows = {};
  for (const spec of mqSpecs) {
    const mq = mqOf(spec.path, style);
    rows[spec.id] = {
      allFour: mq.allFour.rate,
      description: mq.description.rate,
      params: mq.params.rate,
      returns: mq.returns.rate,
      example: mq.example.rate,
      methods: mq.allFour.total,
    };
  }
  out.mq[name] = rows;
  out.md[name] = mdOf(style);
  out.det[name] = detHarbor(style);
}

writeFileSync(resolve(root, "experiments/polish/w2-results.json"), `${JSON.stringify(out, null, 2)}\n`);
const mean = (name) => {
  const rows = Object.values(out.mq[name]);
  return rows.reduce((sum, row) => sum + row.allFour, 0) / rows.length;
};
process.stdout.write(
  JSON.stringify(
    {
      md: out.md,
      det: out.det,
      mqAllFour: Object.fromEntries(Object.keys(styles).map((name) => [name, mean(name)])),
    },
    null,
    2,
  ) + "\n",
);
