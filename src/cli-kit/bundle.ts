/**
 * The CLI's single-file distribution: the compiled SDK and the compiled CLI in
 * one ES module that runs on Node 22 with no install step and no dependency.
 *
 * The CLI body goes inside a block, so its top-level names cannot collide with
 * the SDK's (block declarations shadow, they do not clash). Only its `node:`
 * imports are hoisted out, under `cli*` namespace names the SDK never uses.
 */

const IMPORT_LINE = /^import\s[^;]*from\s+"([^"]+)";\s*$/;

function splitImports(source: string): { imports: string[]; body: string } {
  const imports: string[] = [];
  const body: string[] = [];
  for (const line of source.replace(/^#![^\n]*\n/, "").split("\n")) {
    if (IMPORT_LINE.test(line)) imports.push(line.trim());
    else body.push(line);
  }
  return { imports, body: body.join("\n") };
}

function bindings(line: string): string[] {
  const namespace = /^import\s+\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(line);
  if (namespace) return [namespace[1]!];
  const named = /^import\s*\{([^}]*)\}/.exec(line);
  if (named) return named[1]!.split(",").map((part) => part.trim().split(/\s+as\s+/).pop()!.trim()).filter(Boolean);
  const fallback = /^import\s+([A-Za-z_$][\w$]*)/.exec(line);
  return fallback ? [fallback[1]!] : [];
}

/** Join compiled `dist/sdk.mjs` and `dist/cli.mjs` into one runnable file. Throws on a binding collision. */
export function bundleCli(sdkMjs: string, cliMjs: string): string {
  const sdk = splitImports(sdkMjs);
  const cli = splitImports(cliMjs);
  const cliImports = cli.imports.filter((line) => !/from\s+"\.\/sdk\.mjs"/.test(line));
  const seen = new Set<string>();
  for (const line of [...sdk.imports, ...cliImports]) {
    for (const name of bindings(line)) {
      if (seen.has(name)) throw new Error(`CLI bundle: import binding ${name} is declared twice`);
      seen.add(name);
    }
  }
  if (sdk.body.includes("export async function main(")) throw new Error("CLI bundle: the SDK already exports main");
  const cliBody = cli.body.replace(/^export (async function|function|const|class) /gm, "$1 ");
  return [
    "#!/usr/bin/env node",
    "// Single-file CLI: the SDK followed by the CLI in its own block scope. Generated; do not edit.",
    ...sdk.imports,
    ...cliImports,
    sdk.body.trimEnd(),
    "{",
    cliBody.trimEnd(),
    "}",
    "",
  ].join("\n");
}
