import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isPyReexport, isTsReexport } from "../gates/pr6/kits.js";
import { generateSurfaces, parseOpenApi } from "../../test/helpers/compat.js";

// G6-15 (design-pr6 decision 13): sdk.ts and sdk.py stay as re-export files. The
// scorer reads the files a real generate writes, not a hand-made sample.
describe("G6-15 single files", () => {
  const spec = resolve("examples/harbor/openapi.yaml");
  const files = generateSurfaces(parseOpenApi(spec, readFileSync(spec, "utf8"))).files;

  it("accepts the re-export files generate writes", () => {
    expect(isTsReexport(files["sdk.ts"]!)).toBe(true);
    expect(isPyReexport(files["sdk.py"]!)).toBe(true);
  });

  it("refuses a sdk.py that defines anything beyond the src bootstrap and the re-export", () => {
    const sdk = files["sdk.py"]!;
    expect(isPyReexport(`${sdk}\nclass HarborClient:\n    pass\n`)).toBe(false);
    expect(isPyReexport(`${sdk}\ndef call():\n    return 1\n`)).toBe(false);
    expect(isPyReexport(sdk.replace("_sys.path.insert(0, _SRC)", "_sys.path.insert(0, '/tmp/elsewhere')"))).toBe(false);
    expect(isPyReexport(`import os as _os\n`)).toBe(false);
  });
});
