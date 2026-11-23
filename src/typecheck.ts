import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type * as TypeScript from "typescript";

/**
 * The compiler is loaded on the first check, not when this file is: it is 9 MB of JavaScript, and commands
 * that never typecheck (inspect, names, diff) import this file through the shared command helpers.
 */
let compiler: typeof TypeScript | undefined;
function typescript(): typeof TypeScript {
  return (compiler ??= createRequire(import.meta.url)("typescript") as typeof TypeScript);
}

export interface KitTypeError {
  file: string;
  line: number;
  message: string;
}

/** The `node_modules/@types` that holds node's ambient globals, from this install or from the project being checked. */
function nodeTypeRoot(): string | undefined {
  for (const anchor of [import.meta.url, join(process.cwd(), "package.json")]) {
    try {
      return dirname(dirname(createRequire(anchor).resolve("@types/node/package.json")));
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Strict type errors across the generated TypeScript surfaces in `dir`.
 * Undefined when node's ambient types did not resolve, which callers must report as
 * unverified rather than as clean: a strict program without them cannot tell a real error
 * from a missing global.
 */
export function strictTypeErrors(dir: string, names: string[]): KitTypeError[] | undefined {
  const typeRoot = nodeTypeRoot();
  if (!typeRoot) return undefined;
  const ts = typescript();
  collectGarbage();
  const program = ts.createProgram(
    names.map((name) => join(dir, name)),
    {
      allowImportingTsExtensions: true,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ES2022,
      typeRoots: [typeRoot],
      types: ["node"],
    },
  );
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => ({
    file: diagnostic.file ? basename(diagnostic.file.fileName) : "",
    line: diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : 0,
    message: `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`,
  }));
}

/**
 * One full collection before a program is built. A strict check of a large kit (Stripe's sdk.ts is 5 MB) needs
 * about 1 GB; a caller that just generated or ran that kit holds garbage the collector has not reached, and
 * the program would grow the heap past it instead of reusing it.
 */
function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as unknown;
  if (typeof gc === "function") (gc as () => void)();
}
