#!/usr/bin/env node
// PR 6 test partition (design-pr6 6.1 S0.0). Every test file that generates a kit and reads the emitted SDK
// text is put in one lane: ts, python, go, or shared (it reads more than one language's SDK text). The
// lanes of PR 6 own the files of their language; shared files are rewritten in the integration stage.
//
// node scripts/pr6/partition-tests.mjs [--write scripts/pr6/test-partition.json]
// Not shipped. Deterministic: the output depends only on the test tree.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The test generates a kit, or calls an SDK emitter directly. Without this, SDK file names are someone else's SDK (the reader tests). */
const GENERATES = [
  /\bgenerateSurfaces\b/, /\bgenerateKit\b/, /\bkitFiles\b/, /\bviewKitFiles\b/, /\bkitGroups\b/,
  /helpers\/compat\.js/, /src\/legacy-emit\//, /src\/go\/(emit|format|names|gate|model|runtime|docs)\.js/,
  /src\/py-sdk\//, /src\/ts-sdk-modules\.js/, /src\/package-artifacts\.js/,
  /["'`]generate["'`]/,
];

/** Reads of emitted SDK text, per language. Each pattern is counted once per match. */
const READS = {
  ts: [
    /["'`]sdk\.ts["'`]/g, /["'`]sdk\/[\w./-]+\.ts["'`]/g, /["'`]dist\/sdk\.d\.mts["'`]/g, /["'`]webhooks\.ts["'`]/g,
    /["'`]quickstart\.mjs["'`]/g, /src\/legacy-emit\/(ts|ts-runtime)\.js/g, /src\/ts-sdk-modules\.js/g,
  ],
  python: [
    /["'`]sdk\.py["'`]/g, /["'`]quickstart(_async)?\.py["'`]/g, /["'`]webhooks\.py["'`]/g, /["'`]src\/[\w-]+\/[\w./-]+\.pyi?["'`]/g,
    /src\/legacy-emit\/(py|py-types)\.js/g, /src\/py-sdk\/[\w-]+\.js/g,
  ],
  go: [
    /["'`]go\/[\w./-]+\.go["'`]/g, /["'`]go\/go\.mod["'`]/g, /src\/go\/(emit|format|names|gate|model|runtime)\.js/g,
  ],
};

/** Reads that the design counts (design-pr6 intro, item 1): direct reads of the single-file SDKs. */
const SINGLE_FILE = /files\["sdk\.(ts|py)"\]/g;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "fixtures") out.push(...walk(path));
    } else if (entry.name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

const count = (text, pattern) => (text.match(pattern) ?? []).length;
const files = {};
const lanes = { ts: 0, python: 0, go: 0, shared: 0 };
let singleFileReads = 0;
let singleFileTests = 0;
const tests = walk(join(root, "test")).sort();

for (const path of tests) {
  const text = readFileSync(path, "utf8");
  const single = count(text, SINGLE_FILE);
  if (single) {
    singleFileTests++;
    singleFileReads += single;
  }
  if (!GENERATES.some((pattern) => pattern.test(text))) continue;
  const reads = {};
  for (const [language, patterns] of Object.entries(READS)) {
    const n = patterns.reduce((sum, pattern) => sum + count(text, pattern), 0);
    if (n) reads[language] = n;
  }
  const languages = Object.keys(reads);
  if (!languages.length) continue;
  const lane = languages.length === 1 ? languages[0] : "shared";
  lanes[lane]++;
  files[relative(root, path).split("\\").join("/")] = { lane, reads, singleFileReads: single };
}

const result = {
  schema: "pr6.test-partition/1",
  rule: "a test file is listed when it generates a kit (or calls an SDK emitter) and names emitted SDK files of at least one language; one language is that lane, more than one is shared",
  testFiles: tests.length,
  singleFile: { testFiles: singleFileTests, reads: singleFileReads },
  lanes,
  files,
};
const json = `${JSON.stringify(result, null, 2)}\n`;
const at = process.argv.indexOf("--write");
if (at >= 0) writeFileSync(resolve(root, process.argv[at + 1] ?? "scripts/pr6/test-partition.json"), json);
else process.stdout.write(json);
process.stderr.write(`${tests.length} test files; ${Object.keys(files).length} partitioned: ${JSON.stringify(lanes)}; single-file reads ${singleFileReads} in ${singleFileTests} files\n`);
