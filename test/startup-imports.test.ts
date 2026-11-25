// The TypeScript compiler is 9 MB of JavaScript and takes about 90 ms to load. A static import of it anywhere
// in the modules a command pulls in makes every run of that command pay for it, so the commands that never
// compile anything must not reach one. src/typescript-lazy.ts loads the compiler on first use instead.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** `import ... from "x"` and `export ... from "x"` that survive compilation: `import type` and `export type` do not. */
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\s)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']/gm;

/** Every module `entry` loads when it is imported, by its static imports, and which of them import `target`. */
function importersOf(entry: string, target: string): { modules: number; importers: string[]; files: string[] } {
  const seen = new Set<string>([resolve(entry)]);
  const queue = [resolve(entry)];
  const importers: string[] = [];
  while (queue.length) {
    const file = queue.shift()!;
    for (const match of readFileSync(file, "utf8").matchAll(STATIC_IMPORT)) {
      const specifier = match[1]!;
      if (specifier === target) importers.push(relative(process.cwd(), file));
      if (!specifier.startsWith(".")) continue;
      const source = join(dirname(file), specifier.replace(/\.js$/, ".ts"));
      if (existsSync(source) && !seen.has(source)) {
        seen.add(source);
        queue.push(source);
      }
    }
  }
  return { modules: seen.size, importers, files: [...seen].map((file) => relative(process.cwd(), file)) };
}

describe("what a command loads when it starts", () => {
  it.each(["inspect", "names", "generate", "check", "diff", "serve"])("%s does not load the TypeScript compiler until it compiles something", (command) => {
    const { modules, importers } = importersOf(`src/commands/${command}.ts`, "typescript");
    // The walk found the command's real import graph, not an empty one.
    expect(modules).toBeGreaterThan(50);
    expect(importers).toEqual([]);
  });

  it.each(["inspect", "names", "serve"])("%s does not load the GitHub commands, the audit, the harness or an emitter", (command) => {
    // The shared flag table read two constants from src/github/commands.ts, which loaded all of these for
    // every command: 82 modules and 1.5 MB of JavaScript that a command reading one spec never runs.
    const { files } = importersOf(`src/commands/${command}.ts`, "typescript");
    const heavy = ["src/github/commands.ts", "src/audit.ts", "src/harness.ts", "src/legacy-emit/kit.ts", "src/regression.ts"];
    expect(files.filter((file) => heavy.includes(file))).toEqual([]);
  });

  it("the entry point loads no command and no compiler", () => {
    expect(importersOf("src/cli.ts", "typescript").importers).toEqual([]);
  });
});
