import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { CLIENT_MUTATIONS, mutatePy, mutateTs } from "../src/mutate.js";

describe("client mutations", () => {
  it("nulls email in TypeScript", () => {
    const out = mutateTs("return response.json();", "null_email");
    expect(out).toContain("data.email = null");
  });

  it("nulls email in Python", () => {
    const out = mutatePy("                return json.loads(raw.decode())", "null_email");
    expect(out).toContain('data["email"] = None');
  });

  // Behavior changed on purpose (PR 1, K2): a mutation whose search text is gone from the kit used
  // to return the source unchanged, so the drift lab scored 8 of 10 with 5 lies never planted.
  // It now throws. Repairing them is PR 5's work; this pins which ones rotted. Since the native kits
  // (design-pr6 D4) sdk.ts and sdk.py only re-export the module trees, so every text mutation of them
  // is refused, none planted in silence.
  it("throws on the mutations that no longer apply to the generated Widget kit", () => {
    const spec = resolve("examples/widget/openapi.yaml");
    const files = generateSurfaces(parseOpenApi(spec, readFileSync(spec, "utf8"))).files;
    const ts = files["sdk.ts"] ?? "";
    const py = files["sdk.py"] ?? "";
    const rotted = { ts: [...CLIENT_MUTATIONS], py: [...CLIENT_MUTATIONS] } as { ts: string[]; py: string[] };
    for (const kind of CLIENT_MUTATIONS) {
      if (rotted.ts.includes(kind)) expect(() => mutateTs(ts, kind)).toThrow(`mutation did not apply: ${kind}`);
      else expect(mutateTs(ts, kind)).not.toBe(ts);
      if (rotted.py.includes(kind)) expect(() => mutatePy(py, kind)).toThrow(`mutation did not apply: ${kind}`);
      else expect(mutatePy(py, kind)).not.toBe(py);
    }
  });
});
