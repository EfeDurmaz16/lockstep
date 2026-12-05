/**
 * A kit launcher, bin/<bin>.mjs (design-pr7 6): an agent/ entry compiled to ESM with the repository's TypeScript,
 * the way the SDK's dist is, behind a shebang. An entry names the kit runtime through ../agent/runtime/, so the same
 * text resolves from agent/ (TypeScript, typechecked with the kit) and from bin/ (compiled); the runtime's relative
 * `.js` specifiers become the compiled `.mjs` files the agent group writes. The CLI and the MCP server both use it.
 * The compile goes where generation's other transpiles go (startTranspiles): under generate, the worker threads
 * that already hold the compiler, so generate's own thread does not load it for two small files.
 */
import { startTranspiles } from "../ts-transpile.js";

/** A relative specifier in a static or dynamic import or a re-export: quote, path, quote. */
const RELATIVE_SPECIFIER = /((?:from|import)\s*\(?\s*)(["'])(\.{1,2}\/[^"']+)\2/g;

/**
 * Start compiling the launcher of `entry`; the returned function waits for the compile and returns the launcher
 * text. `specifiers` names exact replacements (a TypeScript module the compiled file must load from dist/, say);
 * every other relative `.js` specifier gets `.mjs`. A relative `.ts` specifier left over is a bug: the compiled
 * file would load TypeScript at run time.
 */
export function startLauncher(entry: string, fileName: string, specifiers: Readonly<Record<string, string>> = {}): () => string {
  const started = startTranspiles([{ source: entry, fileName, emit: "esnext", verbatimModuleSyntax: true }]);
  let text: string | undefined;
  return () => (text ??= finish(started()[0], fileName, specifiers));
}

function finish(compiled: string | undefined, fileName: string, specifiers: Readonly<Record<string, string>>): string {
  if (compiled === undefined) throw new Error(`the launcher ${fileName} compiled to nothing`);
  const rewritten = compiled.replace(RELATIVE_SPECIFIER, (_whole, lead: string, quote: string, path: string) => {
    const target = specifiers[path] ?? path.replace(/\.js$/, ".mjs");
    return `${lead}${quote}${target}${quote}`;
  });
  for (const match of rewritten.matchAll(RELATIVE_SPECIFIER)) {
    if (/\.(?:m|c)?ts$/.test(match[3]!)) throw new Error(`the launcher ${fileName} still names the TypeScript module ${match[3]}`);
  }
  return `#!/usr/bin/env node\n${rewritten}`;
}
