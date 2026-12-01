# Releasing Lockstep and what a release proves

A Lockstep release is one npm tarball. Kits record the release that generated them, and the composite action installs exactly that release in CI. This page is the chain from a tag to a green first CI run, and what each step checks. Nothing in it publishes or pushes on its own; release/README.md has the commands in detail.

## The chain

1. **Cut the tarball.** `pnpm release:pack -- --tag v0.3.0 --out ..` builds the tagged tree, writes `dist/src/build-info.json` (`{ version, commit }`), runs `npm pack`, unpacks the tarball and checks that its generator tree digest equals the packed folder's. It prints the tarball's sha256 and the tree digest, and writes `SHA256SUMS`.
2. **Write the SBOM.** `node release/sbom.mjs ../lockstep-0.3.0.tgz` installs the tarball the way a user does (`--omit=dev --ignore-scripts`) in a scratch folder and writes `lockstep-0.3.0.cdx.json`, CycloneDX 1.5: one component per installed package with npm's integrity digest, and the tarball itself with its sha512, sha256 and generator tree digest.
3. **Publish.** The founder runs the upload. A tool never does.
4. **Generate a kit.** The kit's `artifact-manifest.json` records `generator: { name, version, contract, commit, tree }`. `tree` is sha256 over `package.json` and every file under `dist/src` (`packageTreeDigest` in `src/generator-identity.ts`).
5. **First CI run.** The rendered workflow runs the composite action, pinned by commit. `action/resolve.mjs` reads the record, fetches that version from the registry, checks the registry's integrity digest, recomputes the tree digest and refuses a tarball whose tree differs, with one line naming both digests. Then `lockstep verify` runs with the generator that wrote the kit, so a fresh kit is green.

## What changes when

| Change | GENERATOR_CONTRACT | Quality golden | LOCKSTEP_ACTION_SHA | Kits already generated |
| --- | --- | --- | --- | --- |
| generator output for unchanged inputs | bumped in the same commit (`pnpm contract:guard` fails otherwise) | re-captured in the same commit | unchanged | keep installing their own release; verify reports `generator-upgrade` when run with the new one |
| `action.yml` or `action/*.mjs` | unchanged | re-captured with the pin bump | bumped in a follow-up commit (a commit cannot name itself) | keep their committed pin; regeneration keeps it too |
| a release only (no output change) | unchanged | unchanged | unchanged | can regenerate with it; the record moves, no file else |

`scripts/action-pin-parity.mjs` is the gate for the middle row and for the chain above: it packs the tree, generates fixture kits with the packed build, serves the tarball from a loopback npm registry and runs the action's two scripts under `env -i` for each kit. See docs/ci.md.

## Kit hygiene

Each kit carries files with no API content, written by `src/kit/hygiene.ts` and recorded in its manifest:

- `SECURITY.md`: where to report a vulnerability. With `publish.repository` on GitHub it names the repository's private advisory form; otherwise the spec's `info.contact`; with neither it says so instead of inventing a contact.
- `sbom.cdx.json`: CycloneDX 1.5 of the kit's declared dependencies (the TypeScript dev toolchain from the lockfile, the Python runtime ranges from `pyproject.toml`, Go requires). The release workflow copies it into `release/` and lists it in `SHA256SUMS`.
- `package-lock.json`: the fixed dev toolchain (`@types/node`, `pyright`, `typescript`) with npm's integrity digests. The release workflow runs `npm ci`.
- `ci/requirements-build.txt`: `build` and the `hatchling` backend with every dependency pinned and hashed. The release workflow installs it with `--require-hashes` and builds with `--no-isolation`, so no unhashed backend is fetched.

## Not covered yet

- The wheel and sdist installs in the release workflow's proof steps resolve the kit's Python runtime dependencies (`httpx`, `pydantic`, `typing-extensions`) by range, without hashes.
- Lockstep's own `.github/workflows/release.yml` does not run `release/sbom.mjs` yet.
- A kit generated without `publish.repository` gets a placeholder Go module path (`example.com/<name>`); `lockstep init` in a git repository writes `publish.repository` from the `origin` remote, which fixes it.
