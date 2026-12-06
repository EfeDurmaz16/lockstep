// The import direction of PR 9's layers (design-pr9.md section 1, "Import direction, added to the architecture
// lint"; added at fix-review, it was not built): triangulate, then surface-audit, then docs, then commands. A layer
// imports only layers before it; triangulate may take types (and only types) from docs.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(import.meta.dirname, "..", "src");
const ORDER = ["triangulate", "surface-audit", "docs", "commands"] as const;
type Layer = (typeof ORDER)[number];

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (name.endsWith(".ts")) out.push(path);
  }
  return out;
}

function layerOf(path: string): Layer | undefined {
  const top = relative(SRC, path).split("/")[0];
  return (ORDER as readonly string[]).includes(top ?? "") ? (top as Layer) : undefined;
}

/** Every relative import of a file, static or dynamic, with whether it is type-only. */
export function importsOf(file: string): Array<{ target: string; typeOnly: boolean }> {
  const text = readFileSync(file, "utf8");
  const out: Array<{ target: string; typeOnly: boolean }> = [];
  for (const match of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?from\s+"(\.[^"]+)"/gm)) out.push({ target: resolve(dirname(file), match[3]!), typeOnly: Boolean(match[2]) });
  for (const match of text.matchAll(/\bimport\(\s*"(\.[^"]+)"\s*\)/g)) out.push({ target: resolve(dirname(file), match[1]!), typeOnly: false });
  return out;
}

describe("PR 9 layer import direction", () => {
  it("no layer imports a later one; triangulate takes only types from docs", () => {
    const problems: string[] = [];
    for (const layer of ["triangulate", "surface-audit", "docs"] as const) {
      for (const file of files(join(SRC, layer))) {
        for (const { target, typeOnly } of importsOf(file)) {
          const to = layerOf(target);
          if (!to || to === layer) continue;
          if (ORDER.indexOf(to) < ORDER.indexOf(layer)) continue;
          if (layer === "triangulate" && to === "docs" && typeOnly) continue;
          problems.push(`${relative(SRC, file)} imports ${relative(SRC, target)}${typeOnly ? " (types)" : ""}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
