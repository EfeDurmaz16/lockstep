// No text patching in the native emitters (design-pr6 decision 0.5 and 6.8): src/emit and src/codegen build code
// from symbols and structure, never by editing text they already rendered. The TypeScript scanner walks every
// file and finds `.replace(`, `.replaceAll(`, `.split(x).join(y)` and `new RegExp(`. Each site found must be on
// the list below with its reason; a listed site that is gone fails too, so the list only shrinks.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { typescript } from "../src/typescript-lazy.js";

const ROOT = join(import.meta.dirname, "..");
const SCANNED = ["src/emit", "src/codegen"];

type Kind = "replace" | "replaceAll" | "split-join" | "new RegExp";

/** file and kind, with the reason it is not a text patch. */
const ALLOWED: ReadonlyArray<{ file: string; kind: Kind; count: number; why: string }> = [
  { file: "src/emit/go/prose.ts", kind: "replace", count: 4, why: "strips Markdown headings, list markers and link definitions, and keeps one of a doubled backquote or apostrophe (gofmt would rewrite it), in the spec's own prose (input), before the doc comment is built" },
  { file: "src/emit/go/kit.ts", kind: "new RegExp", count: 1, why: "tests a file stem against Go's build-constraint suffixes (GOOS, GOARCH, _test); it builds no code" },
  { file: "src/emit/go/tests.ts", kind: "split-join", count: 1, why: "fills the route template with a test value to compute the path the emitted test expects on the wire; the result is a value, not code" },
];

function sites(file: string, text = readFileSync(join(ROOT, file), "utf8")): Map<Kind, number> {
  const ts = typescript();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = new Map<Kind, number>();
  const tally = (kind: Kind) => found.set(kind, (found.get(kind) ?? 0) + 1);
  const visit = (node: import("typescript").Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "RegExp") tally("new RegExp");
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      if (name === "replace" || name === "replaceAll") tally(name);
      const target = node.expression.expression;
      if (name === "join" && ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression) && target.expression.name.text === "split") tally("split-join");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .sort();
}

describe("src/emit and src/codegen", () => {
  const found = SCANNED.flatMap(files).flatMap((file) => [...sites(file)].map(([kind, count]) => ({ file, kind, count })));

  it("patch no rendered text outside the allowed list", () => {
    const unlisted = found.filter((site) => !ALLOWED.some((row) => row.file === site.file && row.kind === site.kind && site.count <= row.count));
    expect(unlisted).toEqual([]);
  });

  it("keep no stale row in the allowed list", () => {
    const stale = ALLOWED.filter((row) => (found.find((site) => site.file === row.file && site.kind === row.kind)?.count ?? 0) < row.count);
    expect(stale).toEqual([]);
  });

  it("finds a planted patch of each kind", () => {
    const planted = sites("x.ts", 'a.split("x").join("y"); b.replace(/c/, "d"); b.replaceAll("e", "f"); new RegExp("g"); c.split("h").map(String).join("i");');
    expect(Object.fromEntries(planted)).toEqual({ "split-join": 1, replace: 1, replaceAll: 1, "new RegExp": 1 });
  });
});
