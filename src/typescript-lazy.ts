import { createRequire } from "node:module";
import type * as TypeScript from "typescript";

let compiler: typeof TypeScript | undefined;

/**
 * The TypeScript compiler, loaded the first time something needs it.
 *
 * Loading it costs about 90 ms of every start, and a static `import ts from "typescript"` anywhere in the
 * modules a command pulls in makes every command pay that, `inspect` and `names` included, which never compile
 * anything. So a module a plain command can reach imports the compiler's types only (`import type ts`) and
 * calls this where it needs the compiler itself. test/startup-imports.test.ts holds the rule.
 */
export function typescript(): typeof TypeScript {
  return (compiler ??= createRequire(import.meta.url)("typescript") as typeof TypeScript);
}

let installedVersion: string | undefined;

/**
 * The compiler's version, without loading the compiler: its package.json's version, which is the compiler's
 * `version` (test/ts-transpile.test.ts). Generation names the version (the kit's devDependencies, the
 * precompiled runtime table) on a thread that never loads the compiler (src/ts-transpile.ts).
 */
export function typescriptVersion(): string {
  return compiler?.version ?? (installedVersion ??= (createRequire(import.meta.url)("typescript/package.json") as { version: string }).version);
}

/** True once typescript() has loaded the compiler in this module instance (test/read-perf.test.ts). */
export function typescriptLoaded(): boolean {
  return compiler !== undefined;
}
