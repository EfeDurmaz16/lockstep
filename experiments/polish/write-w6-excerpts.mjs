import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseOpenApi } from "../../dist/src/parse.js";
import { firstResourceName } from "../../dist/src/kit-panel.js";
import { polishExcerptFromIr } from "../../dist/src/polish-excerpt.js";

const specs = [
  { id: "harbor", spec: "examples/harbor/openapi.yaml", sdk: "experiments/polish/w5/harbor/sdk.ts" },
  { id: "polar-slice", spec: "test/fixtures/polar-slice.yaml", sdk: "experiments/polish/w5/polar-slice/sdk.ts" },
  { id: "pokeapi-slice", spec: "test/fixtures/pokeapi-slice.yaml", sdk: "experiments/polish/w5/pokeapi-slice/sdk.ts" },
];

const outDir = resolve("experiments/polish/w6/excerpts");
mkdirSync(outDir, { recursive: true });

for (const spec of specs) {
  const file = resolve(spec.spec);
  const ir = parseOpenApi(file, readFileSync(file, "utf8"));
  const excerpt = polishExcerptFromIr(readFileSync(resolve(spec.sdk), "utf8"), ir);
  writeFileSync(join(outDir, `${spec.id}.ts`), excerpt);
  process.stdout.write(`${spec.id} resource=${firstResourceName(ir)} lines=${excerpt.split("\n").length}\n`);
}
