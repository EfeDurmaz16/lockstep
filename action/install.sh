#!/usr/bin/env bash
# Install the Lockstep CLI for the composite action and put it on PATH.
#
# Default: the action's own checkout is the Lockstep that runs, so the commit
# the workflow pins in `uses: EfeDurmaz16/lockstep@<sha>` is the version that
# runs. Dependencies come from the frozen pnpm lockfile at that commit.
# With LOCKSTEP_TARBALL: install that npm tarball instead (a workspace path,
# or an https URL whose SHA-256 must be given).
set -euo pipefail

fail() {
  echo "::error title=Lockstep install::$1" >&2
  exit 1
}

action_path="${LOCKSTEP_ACTION_PATH:?LOCKSTEP_ACTION_PATH is not set}"
temp="${RUNNER_TEMP:?RUNNER_TEMP is not set}"
github_path="${GITHUB_PATH:?GITHUB_PATH is not set}"
command -v node >/dev/null 2>&1 || fail "node is not on PATH; set up Node before this step"

# The gates run on `inputs.<name> == 'true'`. Any other spelling (yes, True, 1)
# would skip a gate and leave the job green, so only true and false are accepted.
for pair in "verify=${LOCKSTEP_INPUT_VERIFY-true}" "check=${LOCKSTEP_INPUT_CHECK-true}" "upload-report=${LOCKSTEP_INPUT_UPLOAD_REPORT-true}"; do
  name="${pair%%=*}"
  value="${pair#*=}"
  case "$value" in
    true|false) ;;
    *) fail "input $name must be exactly true or false, got '$value'" ;;
  esac
done

prefix="$temp/lockstep-cli"
mkdir -p "$prefix/bin"

sha256_of() {
  node -e 'const c=require("node:crypto"),f=require("node:fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1])).digest("hex"))' "$1"
}

tarball_input="${LOCKSTEP_TARBALL:-}"
expected_sha="${LOCKSTEP_TARBALL_SHA256:-}"
if [ -n "$expected_sha" ] && ! printf '%s' "$expected_sha" | grep -Eq '^[0-9a-f]{64}$'; then
  fail "tarball-sha256 must be 64 lowercase hex characters"
fi

if [ -n "$tarball_input" ]; then
  case "$tarball_input" in
    https://*)
      [ -n "$expected_sha" ] || fail "tarball-sha256 is required when tarball is a URL"
      command -v curl >/dev/null 2>&1 || fail "curl is not on PATH"
      curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
        --output "$prefix/lockstep.tgz" "$tarball_input"
      tarball="$prefix/lockstep.tgz"
      ;;
    *://*)
      fail "tarball must be a workspace path or an https URL"
      ;;
    *)
      [ -f "$tarball_input" ] || fail "tarball not found: $tarball_input"
      tarball="$(cd "$(dirname "$tarball_input")" && pwd)/$(basename "$tarball_input")"
      ;;
  esac
  if [ -n "$expected_sha" ]; then
    actual_sha="$(sha256_of "$tarball")"
    [ "$actual_sha" = "$expected_sha" ] || fail "tarball SHA-256 is $actual_sha, expected $expected_sha"
  fi
  npm install --global --prefix "$prefix/npm" --no-audit --no-fund --ignore-scripts "$tarball" >&2
  entry="$prefix/npm/lib/node_modules/lockstep/bin/lockstep.mjs"
  [ -f "$entry" ] || fail "the tarball did not install a lockstep package"
  source_label="tarball $(basename "$tarball")"
else
  [ -f "$action_path/package.json" ] || fail "no Lockstep checkout at $action_path"
  if [ ! -f "$action_path/dist/src/cli.js" ] || [ ! -f "$action_path/node_modules/yaml/package.json" ]; then
    manager="$(cd "$action_path" && node -p 'require("./package.json").packageManager || ""')"
    printf '%s' "$manager" | grep -Eq '^pnpm@[0-9]+\.[0-9]+\.[0-9]+$' \
      || fail "package.json packageManager must pin an exact pnpm version, found '$manager'"
    (
      cd "$action_path"
      npm exec --yes --package="$manager" -- pnpm install --frozen-lockfile --prod --ignore-scripts --filter lockstep >&2
      node node_modules/typescript/bin/tsc -p tsconfig.build.json
    )
  fi
  entry="$action_path/bin/lockstep.mjs"
  source_label="action checkout"
fi

{
  echo '#!/usr/bin/env bash'
  printf 'exec node %q "$@"\n' "$entry"
} > "$prefix/bin/lockstep"
chmod +x "$prefix/bin/lockstep"

"$prefix/bin/lockstep" help >/dev/null || fail "the installed lockstep does not run"
echo "$prefix/bin" >> "$github_path"
version="$(node -p 'require(process.argv[1]).version' "$(dirname "$(dirname "$entry")")/package.json")"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "version=$version" >> "$GITHUB_OUTPUT"
  echo "path=$prefix/bin/lockstep" >> "$GITHUB_OUTPUT"
fi
echo "Installed Lockstep $version from the $source_label"
