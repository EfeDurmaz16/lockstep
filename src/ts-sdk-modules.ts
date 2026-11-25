import { collectGrowth } from "./memory.js";
import { typescript } from "./typescript-lazy.js";

/**
 * Compile a kit's TypeScript module tree (`sdk/**`) to ESM with declarations, one output file per module, in
 * memory. The native TypeScript pack (src/emit/ts/package.ts) ships the result as the kit's `dist/sdk/**`.
 * Its relative `.ts` specifiers become `.mjs`.
 */

function rewriteImportExtensions(source: string, extension: string): string {
  return source.replace(/(from\s+")(\.{1,2}\/[^"]+)\.ts(")/g, `$1$2${extension}$3`);
}

/**
 * Compile the module tree to ESM, one output file per module, so a bundler can drop
 * every resource the application never imports. Declarations sit next to each file.
 */
export function compileTsSdkModules(files: Record<string, string>): Record<string, string> {
  const emitted: Record<string, string> = {};
  for (const [path, source] of Object.entries(files)) {
    if (!path.startsWith("sdk/") || !path.endsWith(".ts")) continue;
    const base = `dist/${path.slice(0, -3)}`;
    const text = rewriteImportExtensions(source, ".mjs");
    // Each pass parses the module again and leaves the tree behind (src/memory.ts).
    collectGrowth();
    emitted[`${base}.mjs`] = typescript().transpileModule(text, {
      compilerOptions: { module: typescript().ModuleKind.ESNext, target: typescript().ScriptTarget.ES2022, verbatimModuleSyntax: true },
      fileName: `${path.slice(0, -3)}.mts`,
      reportDiagnostics: false,
    }).outputText;
    collectGrowth();
    const declaration = typescript().transpileDeclaration(text, {
      compilerOptions: { target: typescript().ScriptTarget.ES2022 },
      fileName: `${path.slice(0, -3)}.mts`,
      reportDiagnostics: false,
    }).outputText;
    // transpileDeclaration cannot infer: a declaration without an annotation becomes any,
    // and a strict consumer would never see the hole. Fail generation instead.
    const degraded = declaration
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line) && /(?:[:<|(,]\s*)any\b/.test(line));
    if (degraded.length) {
      throw new Error(`SDK module ${path} declares any (annotate it): ${degraded.map((line) => line.trim()).join("; ")}`);
    }
    emitted[`${base}.d.mts`] = declaration;
  }
  return emitted;
}
