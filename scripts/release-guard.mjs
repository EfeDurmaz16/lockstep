// prepublishOnly guard. A laptop `npm publish` or `pnpm publish` from this
// checkout stops here. Releases go out from .github/workflows/release.yml,
// which publishes the tarball the dry run proved (a tarball publish runs no
// lifecycle scripts, so it never reaches this file). Dry runs pass through.
const dryRun = process.env.npm_config_dry_run === "true";
if (!dryRun) {
  process.stderr.write(
    "Refusing to publish from a checkout.\n"
      + "Prove the package with: pnpm release:dry-run\n"
      + "Publish from the release workflow: .github/workflows/release.yml (manual, disabled by default).\n",
  );
  process.exit(1);
}
