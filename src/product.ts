/** The npm package name and the command it installs.
 *
 * The product name is not decided. These two constants are the only place it
 * lives for packaging: `pnpm product:sync` writes them into package.json, and
 * `test/release-package.test.ts` fails when package.json disagrees. Renaming
 * the docs and CLI copy is a separate, deliberate step. */
export const PACKAGE_NAME = "lockstep";
export const BIN_NAME = "lockstep";

/** The User-Agent product token Lockstep sends to registries: the product, never a person's handle or URL. */
export function userAgent(version: string, packageName: string = PACKAGE_NAME): string {
  return `${packageName}/${version}`;
}

/** The file the bin entry points at. Kept stable across a rename. */
export const BIN_PATH = "./bin/lockstep.mjs";

/** The one line a stranger runs to start, in a directory with or without a spec. */
export function startCommand(packageName: string = PACKAGE_NAME, binName: string = BIN_NAME): string {
  return packageName === binName ? `npx ${packageName} init` : `npx --package ${packageName} ${binName} init`;
}

/** False until the npm name above is ours and a release is on the registry.
 * While false, README and docs/install.md lead with the tarball start, which
 * works today, and mention the registry line second. Flip it in the commit
 * that ships the first release; the release dry run then requires the
 * registry line first. */
export const REGISTRY_START_LIVE = false;

/** The file name npm pack gives a version: "@acme/kit" packs to acme-kit-1.0.0.tgz. */
export function tarballName(version: string, packageName: string = PACKAGE_NAME): string {
  return `${packageName.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

/** The start from a tarball in the current directory, with nothing installed first. */
export function tarballStartCommand(version: string, packageName: string = PACKAGE_NAME, binName: string = BIN_NAME): string {
  return `npx --yes --package ./${tarballName(version, packageName)} ${binName} init`;
}

/** The line the install docs lead with. */
export function leadStartCommand(
  version: string,
  options: { packageName?: string; binName?: string; registryLive?: boolean } = {},
): string {
  const packageName = options.packageName ?? PACKAGE_NAME;
  const binName = options.binName ?? BIN_NAME;
  return (options.registryLive ?? REGISTRY_START_LIVE) ? startCommand(packageName, binName) : tarballStartCommand(version, packageName, binName);
}
