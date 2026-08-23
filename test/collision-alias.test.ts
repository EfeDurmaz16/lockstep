import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";

function nestedAliases(ts: string, resource: string): string[] {
  const block = ts.match(new RegExp(`\\b${resource}: \\{[\\s\\S]*?\\n  \\};`))?.[0] ?? "";
  return [...block.matchAll(/^\s{4}([A-Za-z_][A-Za-z0-9_]*): \(/gm)].map((row) => row[1] ?? "");
}

describe("resource alias collisions", () => {
  it("disambiguates PUT/PATCH and sibling GETs without integer suffixes", () => {
    const ir = parseOpenApi("collision-widgets", readFileSync(resolve("test/fixtures/collision-widgets.yaml"), "utf8"));
    const files = generateSurfaces(ir).files;
    const ts = files["sdk.ts"] ?? "";
    const py = files["sdk.py"] ?? "";
    const aliases = nestedAliases(ts, "widgets");

    expect(aliases).toContain("update");
    expect(aliases).toContain("patch");
    expect(aliases).toContain("get");
    expect(aliases.some((name) => name === "getAlgorithm" || name === "algorithm")).toBe(true);
    expect(aliases.every((name) => !/_\d+$/.test(name))).toBe(true);
    expect(ts).not.toMatch(/widgets_update_\d/);
    expect(ts).not.toMatch(/widgets_get_\d/);
    expect(py).not.toMatch(/widgets_update_\d/);
    expect(py).not.toMatch(/=\s*self\.\w+_\d+/);
  });
});
