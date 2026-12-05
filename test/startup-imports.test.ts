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
  it.each(["inspect", "names", "generate", "generate-kit", "check", "diff", "serve", "docs-check"])("%s does not load the TypeScript compiler until it compiles something", (command) => {
    const { modules, importers } = importersOf(`src/commands/${command}.ts`, "typescript");
    // The walk found the command's real import graph, not an empty one.
    expect(modules).toBeGreaterThan(20);
    expect(importers).toEqual([]);
  });

  it("inspect loads what reads a spec and nothing that generates, names, serves or writes the graph file", () => {
    // inspect loaded 92 modules and 1.4 MB of JavaScript, 56 ms before it read a byte of the spec: the project
    // file's reader imported the MCP server emitter (and through it the reference server and node:http), and
    // src/commands/shared.ts imported the generation inputs (the planner, the lock, the CI workflow text).
    // Reading a spec is src/commands/spec-load.ts; the table's formatter and the graph file's writer load in
    // the branch that needs them.
    const { files, modules } = importersOf("src/commands/inspect.ts", "typescript");
    const generation = ["src/commands/shared.ts", "src/kit/inputs.ts", "src/client/plan.ts", "src/lock/v2.ts", "src/ci-workflow.ts"];
    const serving = ["src/mcp-server.ts", "src/mcp-server-runtime.ts", "src/serve.ts"];
    const lazy = ["src/adapter.ts", "src/client/names/solve.ts", "src/graph/serialize.ts", "src/remote-refs.ts"];
    expect(files.filter((file) => [...generation, ...serving, ...lazy].includes(file))).toEqual([]);
    expect(modules).toBeLessThanOrEqual(55);
  });

  it("generate starts its typecheck processes before it loads what generates", () => {
    // The checker processes warm up while the kit renders; started after the generation modules load (about 45
    // ms), they warmed up that much later, and the typecheck finished that much after the kit was written.
    const { files } = importersOf("src/commands/generate.ts", "typescript");
    expect(files).toContain("src/emit/ts-check.ts");
    expect(files.filter((file) => ["src/kit/generate.ts", "src/emit/gates.ts", "src/emit/registry.ts", "src/commands/shared.ts", "src/commands/generate-kit.ts"].includes(file))).toEqual([]);
    expect(readFileSync("src/commands/generate.ts", "utf8")).toContain('await import("./generate-kit.js")');
  });

  it("the command line's dispatch reads specs through spec-load, not through shared", () => {
    // dispatch imported shared.ts to prefetch spec URLs, so every command loaded the generation inputs.
    const dispatch = readFileSync("src/commands/registry.ts", "utf8");
    expect(dispatch).toContain('await import("./spec-load.js")');
    expect(importersOf("src/commands/spec-load.ts", "typescript").files).not.toContain("src/commands/shared.ts");
  });

  it.each(["inspect", "names", "generate", "check"])("%s does not load the yaml package until YAML is read", (command) => {
    // The package is 10 ms of every start. src/source/yaml.ts is its one importer and loads it on first use.
    expect(importersOf(`src/commands/${command}.ts`, "yaml").importers).toEqual([]);
    expect(readFileSync("src/source/yaml.ts", "utf8")).toContain('createRequire(import.meta.url)("yaml")');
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
