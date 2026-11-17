// prepublishOnly guard. A plain `npm publish` or `pnpm publish` from this
// checkout stops here. It is a speed bump, not a lock: `--ignore-scripts` and
// a tarball publish run no lifecycle scripts and never reach this file. The
// real gate is npm 2FA and trusted publishing. Releases go out from
// .github/workflows/release.yml, which publishes the tarball the dry run
// proved. Dry runs pass through.
const dryRun = process.env.npm_config_dry_run === "true";
if (!dryRun) {
  process.stderr.write(
    "Refusing to publish from a checkout.\n"
      + "Prove the package with: pnpm release:dry-run\n"
      + "Publish from the release workflow: .github/workflows/release.yml (manual, disabled by default).\n",
  );
  process.exit(1);
}
