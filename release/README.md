# release

How to cut a Lockstep tarball and the local Docker image by hand, and check both in clean containers. Nothing here publishes or pushes: the tarball stays a file, and the image stays on the machine that built it.

| File | Does |
| --- | --- |
| `pack.mjs` | tag (or folder) to npm tarball, with the version taken from the tag; prints the sha256 |
| `Dockerfile` | one image: Node, Python, uv, Go and git, with the tarball installed; `ENTRYPOINT ["lockstep"]` |
| `image.mjs` | builds the image from a tarball and tags it `lockstep:<version>` |
| `smoke.sh` | runs the install lines of `docs/install.md` in clean `node:22` and `node:26-slim` containers, then the image line |

All three scripts need Node 22 or newer. `pack.mjs` also needs `pnpm install` done in this checkout, because the build borrows its `node_modules`. `image.mjs` and `smoke.sh` need Docker.

## Cut a tarball

From a tag. The tag can stay local; it does not have to be pushed:

```bash
git tag v0.3.0-rc.0
pnpm release:pack -- --tag v0.3.0-rc.0 --out ..
```

What it does, in a scratch folder under the system temp dir (removed at the end, `--keep` keeps it):

1. `git archive` of the tagged commit, so only tracked files are in it.
2. The version from the tag (`v0.3.0-rc.0` gives `0.3.0-rc.0`) is written into the exported `package.json`. The tag must be `v<major>.<minor>.<patch>`, with an optional `-<prerelease>`.
3. `npm run build` there, with this checkout's `node_modules` linked in. The link is removed before packing.
4. `node bin/lockstep.mjs --version` must print `lockstep <version>`.
5. `npm pack --ignore-scripts` into `--out` (default: the current folder), then the version inside the tarball is read back.
6. The tarball path and its sha256 are printed (`--json` prints them as JSON).

The build and npm see only `PATH`, `HOME`, `TMPDIR`, the locale names and `SOURCE_DATE_EPOCH`, plus an empty npm user config, so no token reaches them. With the same tree and the same toolchain the tarball comes out byte for byte the same: two runs on 2026-11-18 gave the same sha256.

From a folder that has no git, for example a copy of a checkout:

```bash
node release/pack.mjs --source ../lockstep-copy --version 0.3.0-rc.0 --out ..
```

The folder is copied first, without `.git`, any `node_modules` and the top-level `dist`, so it is never changed.

## Build the image

```bash
pnpm release:image -- --tarball ../lockstep-0.3.0-rc.0.tgz
docker run --rm lockstep:0.3.0-rc.0 --version
```

`image.mjs` reads the version from the tarball, makes a build context that holds only `Dockerfile` and the tarball, and passes the tarball's file name and sha256 as build arguments. The Dockerfile checks the sha256 before `npm install --global --ignore-scripts`, then checks `lockstep --version`. After the build, `image.mjs` runs `--version` once more with no network. The image is for this machine's architecture only. It runs as the `node` user in `/work`. `--tag <name:tag>` picks another name.

What is in it (measured on the 2026-11-18 build, arm64): Node 26.7.0, Python 3.13.5 (Debian trixie), uv 0.11.26, Go 1.26.11 with `GOTOOLCHAIN=local`, git 2.47.3. The base images are pinned by the digest of their multi-architecture index:

| Image | Digest |
| --- | --- |
| `node:26.7.0-slim` | `sha256:5758d367d7b4f48b73a9bb3530e687e47efb289f3b43f9c0450a25225ae0db5d` |
| `golang:1.26` | `sha256:4165ee6bf3b7811fd7b40373290405c83d0167dcb87ee5f29c427cdcef45ff8f` |
| `ghcr.io/astral-sh/uv:0.11.26` | `sha256:3d868e555f8f1dbc324afa005066cd11e1053fc4743b9808ca8025283e65efa5` |

To move a base image: `docker pull <image>`, read `docker image inspect --format '{{json .RepoDigests}}' <image>`, and change the `ARG` line in the Dockerfile.

## Check both in clean containers

```bash
release/smoke.sh --tarball ../lockstep-0.3.0-rc.0.tgz --json smoke.json
```

For the tarball, a fresh `node:22` container and a fresh `node:26-slim` container each get the tarball copied into an empty `/smoke` folder. The repository is not mounted, so nothing of this checkout is visible. Each runs the block under `<!-- release/smoke.sh: tarball -->` in `docs/install.md`. For the image, the block under `<!-- release/smoke.sh: image -->` runs here against `lockstep:<version>` (`--image` picks another). In every line the version written in the doc is replaced by the version of the tarball, and every `lockstep --version` must print exactly that version. The image must already be on this machine: `smoke.sh` never pulls it. The containers download the tarball's dependencies from npm.

`--json` writes the record gate G2-13 reads:

```json
{
  "schema": "lockstep.release-smoke/v1",
  "tag": "v0.3.0-rc.0",
  "commit": "<40-hex sha>",
  "expected": "0.3.0-rc.0",
  "ok": true,
  "tarball": { "file": "lockstep-0.3.0-rc.0.tgz", "sha256": "...", "version": "0.3.0-rc.0", "exit": 0, "containers": [{ "image": "node:22", "digest": "node@sha256:...", "exit": 0, "version": "0.3.0-rc.0", "seconds": 10 }] },
  "image": { "name": "lockstep:0.3.0-rc.0", "id": "sha256:...", "version": "0.3.0-rc.0", "exit": 0 }
}
```

`version` is `null` when nothing was printed. `commit` is the source the tarball was packed from: `--commit <sha>` (pass the commit `pack.mjs --tag` printed, or the one a `--source` export was made from), else the HEAD of this checkout. G2-13 refuses a record whose commit is not HEAD, or an ancestor of HEAD with `release/`, `package.json`, `docs/install.md` and `bin/` unchanged since. `smoke.sh` exits 0 when the tarball and the image both pass, 1 when one fails, and 2 on a usage error.

## Action pins

Every `uses:` in `.github/workflows/`, in the workflow snippets of `docs/github.md` and `docs/ci.md`, and in `apps/bot/examples/workflows/` names a full commit sha, with the tag in a trailing comment. Every workflow has a top-level `permissions` block of `contents: read`, and a job that needs more asks for it itself. Every `actions/checkout` sets `persist-credentials: false`. The bench checks all three (`ci-github/CG-07`, `security/SEC-06`).

The repository's own workflows keep the major version they used before they were pinned, so no step changed behavior. The shas were read on 2026-11-18 without a token from `GET /repos/<owner>/<repo>/git/matching-refs/tags/v`, and an annotated tag was followed through `GET /repos/<owner>/<repo>/git/tags/<sha>` to its commit. The comment names the most exact tag on that commit.

| Action | Tag | Commit | Used in |
| --- | --- | --- | --- |
| `actions/checkout` | v4.4.0 | `11d5960a326750d5838078e36cf38b85af677262` | `ci.yml`, `corpus.yml`, `release.yml`, `docs/github.md` |
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` | `corpus-gate.yml`, `github-app.yml`, `docs/ci.md`, the App examples, the kit template |
| `actions/setup-node` | v4.4.0 | `49933ea5288caeca8642d1e84afbd3f7d6820020` | `ci.yml`, `corpus.yml`, `release.yml` |
| `actions/setup-node` | v7.0.0 | `820762786026740c76f36085b0efc47a31fe5020` | `github-app.yml`, the App examples |
| `actions/setup-node` | v7.1.0 | `949feb2413d6458794dcd2491c4babbbce0c15c1` | `corpus-gate.yml` |
| `actions/setup-go` | v5.6.0 | `40f1582b2485089dde7abd97c1529aa768e1baff` | `ci.yml` |
| `astral-sh/setup-uv` | v6.8.0 | `d0cc045d04ccac9d8b7881df0226f9e82c39688e` | `ci.yml`, `corpus.yml` (the `v6` tag is annotated) |
| `astral-sh/setup-uv` | v10.3.3 | `68559e99cc807c1eb7e9238fd43a15bba460eec2` | `corpus-gate.yml` |
| `actions/cache` | v4.3.0 | `0057852bfaa89a56745cba8c7296529d2fc39830` | `corpus.yml` |
| `actions/cache/restore`, `actions/cache/save` | v6.1.0 | `55cc8345863c7cc4c66a329aec7e433d2d1c52a9` | `corpus-gate.yml` |
| `actions/upload-artifact` | v4.6.2 | `ea165f8d65b6e75b540449e92b4886f43607fa02` | `corpus.yml`, `release.yml` |
| `actions/upload-artifact` | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` | `corpus-gate.yml` |
| `actions/download-artifact` | v4.3.0 | `d3f86a106a0bac45b974a628896c90dbdf5c8093` | `corpus.yml`, `release.yml` |
| `actions/download-artifact` | v8.0.2 | `9000827ccba6bdab643e8b6fd33ac0654aef8333` | `corpus-gate.yml` |

The pins that were already in the tree (v7 and later, and those of `release.yml`) were read again the same way and all match. The kit's own CI template lives in `src/ci-workflow.ts` (`ACTION_PINS`) and is not edited from here.

`uvx --from zizmor zizmor --offline .github/workflows` (zizmor 1.32.0) reports no high or medium finding. It reports 14 low `adhoc-packages` findings, one for each global install of a pinned npm or corepack version. The `--persona=auditor` run adds `template-injection` on `${{ matrix.shard }}` in run scripts, missing `concurrency` blocks, and an `id-token: write` without a comment in `release.yml`. Those were left as they are, because fixing them changes what a step runs.
