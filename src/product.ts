/** The npm package name and the command it installs.
 *
 * The product name is not decided. These two constants are the only place it
 * lives for packaging: `pnpm product:sync` writes them into package.json, and
 * `test/release-package.test.ts` fails when package.json disagrees. Renaming
 * the docs and CLI copy is a separate, deliberate step. */
export const PACKAGE_NAME = "lockstep";
export const BIN_NAME = "lockstep";

/** The file the bin entry points at. Kept stable across a rename. */
export const BIN_PATH = "./bin/lockstep.mjs";

/** The one line a stranger runs to start, in a directory with or without a spec. */
export function startCommand(packageName: string = PACKAGE_NAME, binName: string = BIN_NAME): string {
  return packageName === binName ? `npx ${packageName} init` : `npx --package ${packageName} ${binName} init`;
}
