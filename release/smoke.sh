#!/usr/bin/env bash
# Clean-container check of a Lockstep tarball and of the local image: the install lines of
# docs/install.md, then `lockstep --version`, which must print the version the tarball carries.
#
#   release/smoke.sh --tarball <lockstep-X.Y.Z.tgz> [--image <name:tag>] [--tag <vX.Y.Z>] [--commit <sha>] [--json <file>]
#
# Tarball: a fresh node:22 container and a fresh node:26-slim container each get the tarball copied
# into an empty /smoke folder (no bind mount: nothing of this checkout is visible) and run the lines
# under the `<!-- release/smoke.sh: tarball -->` marker in docs/install.md. Image: the line under the
# `<!-- release/smoke.sh: image -->` marker runs here, against the image (default lockstep:<version>).
# In every line the version written in the doc is replaced by the version under test.
#
# --json <file> writes { tag, commit, tarball: { version, sha256, exit, ... }, image: { version, exit, ... } },
# the record gate G2-13 reads. commit is the source the tarball was packed from (--commit, default the HEAD of
# this checkout, whose docs/install.md the lines come from); the gate refuses a record whose commit is not the
# build it gates. Exit 0 when both pass, 1 when one fails, 2 on a usage error.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
docs="$(dirname "$here")/docs/install.md"
containers="node:22 node:26-slim"

usage() {
  echo "usage: release/smoke.sh --tarball <lockstep-X.Y.Z.tgz> [--image <name:tag>] [--tag <vX.Y.Z>] [--commit <sha>] [--json <file>]" >&2
  exit 2
}

tarball="" image="" tag="" json="" commit=""
while [ $# -gt 0 ]; do
  case "$1" in
    --tarball | --image | --tag | --json | --commit)
      [ $# -ge 2 ] || usage
      case "$1" in
        --tarball) tarball=$2 ;;
        --image) image=$2 ;;
        --tag) tag=$2 ;;
        --json) json=$2 ;;
        --commit) commit=$2 ;;
      esac
      shift 2
      ;;
    --) shift ;;
    *) echo "unknown option $1" >&2; usage ;;
  esac
done
[ -n "$tarball" ] || usage
[ -n "$commit" ] || commit=$(git -C "$here" rev-parse --verify --quiet HEAD 2>/dev/null || true)
[ -z "$commit" ] || [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "--commit must be a 40-hex commit sha" >&2; exit 2; }
[ -f "$tarball" ] || { echo "$tarball does not exist" >&2; exit 2; }
command -v docker >/dev/null || { echo "docker is not on PATH" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker is not running" >&2; exit 2; }

file=$(basename "$tarball")
[[ "$file" =~ ^lockstep-[0-9A-Za-z.+-]+\.tgz$ ]] || { echo "$file is not named lockstep-<version>.tgz" >&2; exit 2; }
version=$(tar -xzOf "$tarball" package/package.json | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => process.stdout.write(String(JSON.parse(s).version)))')
[[ "$version" =~ ^[0-9A-Za-z.+-]+$ ]] || { echo "$file carries no usable version" >&2; exit 2; }
image=${image:-lockstep:$version}
tag=${tag:-v$version}
[[ "$image" =~ ^[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] || { echo "--image $image is not <name>:<tag>" >&2; exit 2; }
[[ "$tag" =~ ^v[0-9A-Za-z.+-]+$ ]] || { echo "--tag $tag is not v<version>" >&2; exit 2; }
if command -v sha256sum >/dev/null; then sha=$(sha256sum "$tarball" | cut -d' ' -f1); else sha=$(shasum -a 256 "$tarball" | cut -d' ' -f1); fi

# The lines of the first fenced block after a marker, without blank lines and comments.
block() {
  awk -v marker="<!-- release/smoke.sh: $1 -->" '
    $0 == marker { found = 1; next }
    found && !open && /^```/ { open = 1; next }
    open && /^```/ { exit }
    open && NF && $1 !~ /^#/ { print }
  ' "$docs"
}
tarball_lines=$(block tarball | sed -E "s#lockstep-[0-9A-Za-z.+-]+\.tgz#$file#g")
image_lines=$(block image | sed -E "s#lockstep:[0-9A-Za-z._+-]+#$image#g")
[ -n "$tarball_lines" ] || { echo "docs/install.md has no block under <!-- release/smoke.sh: tarball -->" >&2; exit 2; }
[ -n "$image_lines" ] || { echo "docs/install.md has no block under <!-- release/smoke.sh: image -->" >&2; exit 2; }
wanted=$(printf '%s\n' "$tarball_lines" | grep -c -- '--version' || true)

scratch=$(mktemp -d "${TMPDIR:-/tmp}/lockstep-smoke.XXXXXX")
created=""
cleanup() {
  for name in $created; do docker rm --force "$name" >/dev/null 2>&1 || true; done
  rm -rf "$scratch"
}
trap cleanup EXIT

# The version a log printed: the first `lockstep <version>` line, or empty.
printed() { sed -n 's/^lockstep \([0-9A-Za-z.+-]*\)$/\1/p' "$1" | head -n 1; }

tarball_exit=0 first_wrong="" all_printed=1 rows=""
mkdir "$scratch/smoke"
cp "$tarball" "$scratch/smoke/$file"
for base in $containers; do
  name="lockstep-smoke-$$-$(printf '%s' "$base" | tr -c 'a-z0-9' '-')"
  log="$scratch/$name.log"
  docker create --name "$name" "$base" sh -ec "cd /smoke
$tarball_lines" >/dev/null
  created="$created $name"
  docker cp "$scratch/smoke/." "$name:/smoke" >/dev/null
  start=$(date +%s)
  set +e
  docker start --attach "$name" >"$log" 2>&1
  status=$?
  set -e
  seconds=$(($(date +%s) - start))
  got=$(printed "$log")
  matches=$(grep -Fxc "lockstep $version" "$log" || true)
  if [ "$status" -eq 0 ] && [ "$matches" -ge "$wanted" ]; then
    echo "$base: exit 0, printed lockstep $got $matches of $wanted times (${seconds} s)"
  else
    [ "$status" -ne 0 ] || status=1
    echo "$base: FAILED, exit $status, printed lockstep ${got:-nothing} $matches of $wanted times; last lines:"
    tail -n 15 "$log" | sed 's/^/  /'
    [ "$tarball_exit" -ne 0 ] || tarball_exit=$status
  fi
  if [ "$got" != "$version" ]; then
    [ "$all_printed" -eq 0 ] || first_wrong=$got
    all_printed=0
  fi
  digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$base" 2>/dev/null || true)
  [[ "$digest" =~ ^[a-z0-9./_-]+@sha256:[0-9a-f]{64}$ ]] || digest=""
  rows="$rows${rows:+, }{ \"image\": \"$base\", \"digest\": \"$digest\", \"exit\": $status, \"version\": \"$got\", \"seconds\": $seconds }"
  docker rm --force "$name" >/dev/null 2>&1 || true
done

# The tarball version is the expected one only when every container printed it.
if [ "$all_printed" -eq 1 ]; then tarball_version=$version; else tarball_version=$first_wrong; fi

log="$scratch/image.log"
# The image line would pull a missing name from a registry; this check only runs a local build.
if docker image inspect "$image" >/dev/null 2>&1; then
  set +e
  sh -ec "$image_lines" >"$log" 2>&1
  image_exit=$?
  set -e
else
  echo "$image is not on this machine (release/image.mjs builds it; smoke.sh never pulls it)" >"$log"
  image_exit=125
fi
image_version=$(printed "$log")
image_matches=$(grep -Fxc "lockstep $version" "$log" || true)
if [ "$image_exit" -eq 0 ] && [ "$image_matches" -ge 1 ]; then
  echo "$image: exit 0, printed lockstep $image_version"
else
  [ "$image_exit" -ne 0 ] || image_exit=1
  echo "$image: FAILED, exit $image_exit, printed lockstep ${image_version:-nothing}; last lines:"
  tail -n 15 "$log" | sed 's/^/  /'
fi
image_id=$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null || true)
[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || image_id=""

if [ -n "$json" ]; then
  str() { if [ -n "$1" ]; then printf '"%s"' "$1"; else printf 'null'; fi; }
  ok=false
  [ "$tarball_exit" -eq 0 ] && [ "$image_exit" -eq 0 ] && ok=true
  {
    printf '{\n  "schema": "lockstep.release-smoke/v1",\n  "tag": "%s",\n  "commit": %s,\n  "expected": "%s",\n  "ok": %s,\n' "$tag" "$(str "$commit")" "$version" "$ok"
    printf '  "tarball": { "file": "%s", "sha256": "%s", "version": %s, "exit": %s, "containers": [%s] },\n' "$file" "$sha" "$(str "$tarball_version")" "$tarball_exit" "$rows"
    printf '  "image": { "name": "%s", "id": %s, "version": %s, "exit": %s }\n}\n' "$image" "$(str "$image_id")" "$(str "$image_version")" "$image_exit"
  } >"$json"
  echo "wrote $json"
fi
[ "$tarball_exit" -eq 0 ] && [ "$image_exit" -eq 0 ]
