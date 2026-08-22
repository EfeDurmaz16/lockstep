import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseOpenApi } from "../../dist/src/parse.js";
import { generateSurfaces } from "../../dist/src/generate.js";
import { measureDocCompleteness, formatPct } from "../../dist/src/richness.js";
import { stripTsProse } from "../../dist/src/polish.js";

const specs = [
  { id: "harbor", spec: "examples/harbor/openapi.yaml", polished: "experiments/polish/w5/harbor/sdk.ts" },
  { id: "polar-slice", spec: "test/fixtures/polar-slice.yaml", polished: "experiments/polish/w5/polar-slice/sdk.ts" },
  { id: "pokeapi-slice", spec: "test/fixtures/pokeapi-slice.yaml", polished: "experiments/polish/w5/pokeapi-slice/sdk.ts" },
];

for (const spec of specs) {
  const file = resolve(spec.spec);
  const ir = parseOpenApi(file, readFileSync(file, "utf8"));
  const beforeSdk = generateSurfaces(ir).files["sdk.ts"] ?? "";
  const afterSdk = readFileSync(resolve(spec.polished), "utf8");
  const before = measureDocCompleteness(beforeSdk);
  const after = measureDocCompleteness(afterSdk);
  const names = stripTsProse(beforeSdk) === stripTsProse(afterSdk);
  process.stdout.write(
    `${spec.id} MQ ${formatPct(before.allFour.rate)} -> ${formatPct(after.allFour.rate)} namesIdentical=${names} desc ${formatPct(before.description.rate)}/${formatPct(after.description.rate)} params ${formatPct(before.params.rate)}/${formatPct(after.params.rate)} returns ${formatPct(before.returns.rate)}/${formatPct(after.returns.rate)} example ${formatPct(before.example.rate)}/${formatPct(after.example.rate)}\n`,
  );
}
