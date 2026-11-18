// Readers over a source tree for the architecture criteria, and a writer for the small fake trees
// their red fixtures judge. A tool subject's root is the repo; a fixture's root is the fake tree.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FixtureContext } from "../../core/criterion.js";
import { listFiles } from "../../core/paths.js";
import type { Subject } from "../../core/types.js";

export interface SourceFile {
  path: string;
  text: string;
  lines: number;
}

export function sourceFiles(root: string, dir = "src"): SourceFile[] {
  const base = join(root, dir);
  if (!existsSync(base)) return [];
  return listFiles(base)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .map((file) => {
      const text = readFileSync(join(base, file), "utf8");
      return { path: `${dir}/${file}`, text, lines: text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0) };
    });
}

/** Value imports (not `import type`) of a TS file, resolved to repo-relative .ts paths. */
export function valueImports(file: SourceFile): string[] {
  const out: string[] = [];
  const add = (specifier: string): void => {
    if (!specifier.startsWith(".")) return;
    const parts = file.path.split("/").slice(0, -1);
    for (const segment of specifier.split("/")) {
      if (segment === "..") parts.pop();
      else if (segment !== ".") parts.push(segment);
    }
    out.push(parts.join("/").replace(/\.js$/, ".ts"));
  };
  for (const match of file.text.matchAll(/^\s*(?:import|export)\s+(?!type\b)([^;'"]*?)\bfrom\s+"([^"]+)"/gm)) {
    const clause = match[1]!.trim();
    // `import { type A, type B } from` is type-only too.
    if (/^\{[^}]*\}$/.test(clause) && clause.slice(1, -1).split(",").every((part) => !part.trim() || /^type\s/.test(part.trim()))) continue;
    add(match[2]!);
  }
  for (const match of file.text.matchAll(/^\s*import\s+"([^"]+)"/gm)) add(match[1]!);
  return out;
}

/** Strongly connected components with more than one file, or a file importing itself (Tarjan). */
export function importCycles(files: readonly SourceFile[]): string[][] {
  const graph = new Map(files.map((file) => [file.path, valueImports(file).filter((target) => target !== file.path || true)]));
  const known = new Set(graph.keys());
  let index = 0;
  const indexes = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  const visit = (node: string): void => {
    indexes.set(node, index);
    low.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!known.has(next)) continue;
      if (!indexes.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node)!, low.get(next)!));
      } else if (onStack.has(next)) low.set(node, Math.min(low.get(node)!, indexes.get(next)!));
    }
    if (low.get(node) === indexes.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1 || (graph.get(node) ?? []).includes(node)) cycles.push(component.sort());
    }
  };
  for (const node of graph.keys()) if (!indexes.has(node)) visit(node);
  return cycles;
}

/** Write a fake tree (path to content) into a fresh dir under the fixture scratch and return it as a fixture subject. */
export async function fakeTree(fx: FixtureContext, name: string, files: Record<string, string>): Promise<Subject> {
  const dir = join(fx.scratch, name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return fx.canned(dir);
}

/** n lines of harmless TypeScript. */
export function filler(lines: number, prefix = "line"): string {
  return Array.from({ length: lines }, (_, index) => `export const ${prefix}${index} = ${index};`).join("\n") + "\n";
}
