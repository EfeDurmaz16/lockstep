import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseOpenApi } from "../../dist/src/parse.js";
import { generateSurfaces } from "../../dist/src/generate.js";
import { firstResourceName } from "../../dist/src/kit-panel.js";
import { polishExcerptFromIr } from "../../dist/src/polish-excerpt.js";

const specs = [
  { id: "harbor", path: "examples/harbor/openapi.yaml" },
  { id: "polar-slice", path: "test/fixtures/polar-slice.yaml" },
  { id: "pokeapi-slice", path: "test/fixtures/pokeapi-slice.yaml" },
];

const outDir = resolve("experiments/polish/w4/excerpts");
mkdirSync(outDir, { recursive: true });

for (const spec of specs) {
  const file = resolve(spec.path);
  const text = readFileSync(file, "utf8");
  const ir = parseOpenApi(file, text);
  const sdk = generateSurfaces(ir).files["sdk.ts"] ?? "";
  const excerpt = polishExcerptFromIr(sdk, ir);
  const dest = join(outDir, `${spec.id}.ts`);
  writeFileSync(dest, excerpt);
  process.stdout.write(`${spec.id} resource=${firstResourceName(ir)} lines=${excerpt.split("\n").length} -> ${dest}\n`);
}
