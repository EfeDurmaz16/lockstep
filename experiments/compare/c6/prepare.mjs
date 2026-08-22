import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  C6_FAMILY1_OPPONENT,
  C6_FAMILY1_SPEC,
  C6_FAMILY1_SPEC_PATH,
} from "../../../dist/src/compare-c6.js";
import { generateWithOpenApiGenerator, recordedOpenApiGeneratorCommand } from "../../../dist/src/compare-generator.js";
import {
  firstResourceName,
  k14OursFirst,
  prepareK14Excerpt,
  writeK14Prompt,
} from "../../../dist/src/kit-panel.js";
import { generateSurfaces } from "../../../dist/src/generate.js";
import { parseOpenApi } from "../../../dist/src/parse.js";
import { packageRoot } from "../../../dist/src/project.js";
import { writeGenerated } from "../../../dist/src/write.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = packageRoot();
const rel = (path) => (path ? relative(root, path).replaceAll("\\", "/") : "");
const specPath = join(root, C6_FAMILY1_SPEC_PATH);
const ir = parseOpenApi(C6_FAMILY1_SPEC, readFileSync(specPath, "utf8"));
const first = firstResourceName(ir);
const resource = ir.resources.find((row) => row.name === first);
const oursOut = join(here, "out", C6_FAMILY1_SPEC);
const theirsOut = join(root, "experiments/compare/openapi-ts", C6_FAMILY1_SPEC);
const files = generateSurfaces(ir, { sanitizeIds: true }).files;
mkdirSync(oursOut, { recursive: true });
writeGenerated(oursOut, files);

const generated = await generateWithOpenApiGenerator({
  specPath,
  outDir: theirsOut,
  generator: "typescript-fetch",
  cwd: root,
});
if (!generated.ok) {
  throw new Error(generated.detail);
}

const prepared = prepareK14Excerpt({
  id: C6_FAMILY1_OPPONENT,
  sdk: files["sdk.ts"] ?? "",
  vendorRoot: theirsOut,
  resource: first,
  singular: resource?.singular ?? first,
});
const oursFirst = k14OursFirst(C6_FAMILY1_OPPONENT);
const prompt = writeK14Prompt([
  { id: C6_FAMILY1_OPPONENT, oursFirst, ours: prepared.ours, theirs: prepared.theirs },
]);
mkdirSync(join(here, "packs"), { recursive: true });
mkdirSync(join(here, "excerpts"), { recursive: true });
writeFileSync(join(here, "packs", "PROMPT.md"), `${prompt}\n`);
writeFileSync(join(here, "excerpts", `${C6_FAMILY1_OPPONENT}-ours.ts`), `${prepared.ours}\n`);
writeFileSync(join(here, "excerpts", `${C6_FAMILY1_OPPONENT}-theirs.ts`), `${prepared.theirs}\n`);
writeFileSync(
  join(here, "selection.json"),
  `${JSON.stringify(
    {
      id: C6_FAMILY1_OPPONENT,
      spec: C6_FAMILY1_SPEC,
      specPath: C6_FAMILY1_SPEC_PATH,
      firstResource: first,
      oursFirst,
      ours: oursFirst ? "A" : "B",
      theirs: oursFirst ? "B" : "A",
      rule: `sha1("${C6_FAMILY1_OPPONENT}")[0] % 2`,
      generatorCommand: recordedOpenApiGeneratorCommand("typescript-fetch"),
      categoryLines: prepared.categoryLines,
      shortfall: prepared.shortfall,
      lineCount: prepared.lineCount,
      theirsLineCount: prepared.theirsLineCount,
      theirsErrorFile: rel(prepared.selection.theirsErrorFile),
      theirsResourceFile: rel(prepared.selection.theirsResourceFile),
      resourceFallback: prepared.selection.resourceFallback,
    },
    null,
    2,
  )}\n`,
);
console.log(
  JSON.stringify(
    {
      id: C6_FAMILY1_OPPONENT,
      first,
      oursFirst,
      oursLines: prepared.lineCount,
      theirsLines: prepared.theirsLineCount,
      categoryLines: prepared.categoryLines,
      shortfall: prepared.shortfall,
      fallback: prepared.selection.resourceFallback,
      theirsResourceFile: prepared.selection.theirsResourceFile,
      theirsErrorFile: prepared.selection.theirsErrorFile,
    },
    null,
    2,
  ),
);
