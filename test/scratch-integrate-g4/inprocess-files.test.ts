// Copy into test/<scratch dir>/ and run with vitest (G0_FILES_OUT=<dir> to write elsewhere). Writes JSON.stringify(generateSurfaces(parseOpenApi(file, text)).files)
// with default options for every kit of the kit-diff set. Delete the copy after use.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { generateSurfaces } from "../../src/generate.js";
import { parseOpenApi } from "../../src/parse.js";

const BASE = "/tmp/lockstep-c2/scratch-pr3/baseline";
const OUT = process.env.G0_FILES_OUT ?? join(BASE, "files");
const WT = "/tmp/lockstep-c2/pr3";

test("in-process generateSurfaces baselines", { timeout: 600_000 }, () => {
  const kitset = JSON.parse(readFileSync(join(BASE, "kitset.json"), "utf8")) as { ids: string[] };
  const specs = JSON.parse(readFileSync(join(BASE, "specs.json"), "utf8")) as Record<string, string>;
  const paths: Record<string, string> = { harbor: `${WT}/examples/harbor/openapi.yaml`, widget: `${WT}/examples/widget/openapi.yaml`, ...specs };
  mkdirSync(OUT, { recursive: true });
  for (const id of kitset.ids) {
    const file = paths[id]!;
    const files = generateSurfaces(parseOpenApi(file, readFileSync(file, "utf8"))).files;
    writeFileSync(join(OUT, `${id}.json`), JSON.stringify(files));
    expect(Object.keys(files).length).toBeGreaterThan(0);
  }
});
