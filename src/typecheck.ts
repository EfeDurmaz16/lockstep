import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { collectGarbage } from "./memory.js";
import { typescript } from "./typescript-lazy.js";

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
/** A diagnostic's file as the kit names it (sdk/resources/orders.ts, not orders.ts, which sdk/models/orders.ts shares); a file outside the kit by its base name. */
function kitPath(dir: string, fileName: string): string {
  const rel = relative(dir, fileName).split("\\").join("/");
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? basename(fileName) : rel;
}

export function strictTypeErrors(dir: string, names: string[]): KitTypeError[] | undefined {
  const typeRoot = nodeTypeRoot();
  if (!typeRoot) return undefined;
  const ts = typescript();
  // A caller that just generated or ran a large kit holds garbage; the program reuses that heap.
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
    file: diagnostic.file ? kitPath(dir, diagnostic.file.fileName) : "",
    line: diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : 0,
    message: `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`,
  }));
}

