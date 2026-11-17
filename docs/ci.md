# CI

Lockstep runs in your own GitHub Actions, with your own secrets. Nothing is hosted.

Two things used to break here, and they decide how the rest works:

1. **A clean runner has no `lockstep`.** The old generated job called it and nothing installed it, so it exited 127. Every rendered workflow now installs Lockstep through the composite action at the root of this repository, pinned to a full commit SHA.
2. **A green check did not mean the SDK was current.** A spec edit without regeneration passed CI while 19 generated files were stale, because `lockstep check` regenerates fresh temporary surfaces and never reads the committed kit. `lockstep verify` is the drift gate that does read it.

## What runs when

| Trigger | Job | Commands | Permissions | Secrets |
| --- | --- | --- | --- | --- |
| pull request, push to the default branch | `verify` | `lockstep verify`, then `lockstep check` | `contents: read` | none |
| nightly (04:23 UTC) and manual dispatch | `nightly` | `lockstep trust` (GET only), plus `lockstep audit` where the project has published clients | `contents: read` | `LOCKSTEP_TOKEN`, optional `LOCKSTEP_BASE_URL` |
| tag `v*` (kit only) | `build`, runtimes, publish | the release jobs described in [generate.md](generate.md) | build `contents: read`; publish adds `id-token: write` only | none, OIDC trusted publishing |

Secrets are read only by scheduled jobs, never by a pull request job. Every action is pinned to a full commit SHA. No run script expands a `${{ }}` expression; values reach scripts through `env`.

## Set it up

**The kit is its own repository** (what `lockstep generate` writes, `generate.out: .`): copy `ci/lockstep.yml` to `.github/workflows/lockstep.yml`.

**The API repository holds `lockstep.yaml` and commits the kit under `generate.out`**: copy [`examples/github/lockstep.yml`](../examples/github/lockstep.yml) to `.github/workflows/lockstep.yml`. Or write the step yourself:

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
  with:
    persist-credentials: false
- uses: EfeDurmaz16/lockstep@<commit sha> # lockstep-action
  with:
    working-directory: .   # the folder that holds lockstep.yaml
```

For the nightly job, add `LOCKSTEP_TOKEN` as a repository secret, and `LOCKSTEP_BASE_URL` when the API is not at the spec's server URL. Do not print them and do not put them in `lockstep.yaml`. When the spec declares auth, the nightly job fails with `set GitHub secret LOCKSTEP_TOKEN` until the secret exists.

## `lockstep verify`

```text
lockstep verify [spec] [--out dir] [--config file] [--json] [--report dir]
```

It regenerates the kit in memory from the spec, `lockstep.yaml`, and the committed `lockstep.lock`, then compares every file byte for byte with the kit under `generate.out`. It writes nothing to the kit. On Harbor it takes under a second.

`artifact-manifest.json` is the generation record: the hash of every byte generation wrote. Comparing three things per file (committed bytes, the record, a fresh regeneration) tells the causes apart:

| State | Means | Cause column |
| --- | --- | --- |
| `stale` | committed bytes match the record, a fresh regeneration differs | the input that moved: `spec`, `project` (`lockstep.yaml`), `lockfile`, or `generator` when none moved |
| `edited` | committed bytes differ from the record | `hand-edit`. Regenerating overwrites it, so move the change into the spec or `lockstep.yaml` (naming, overlay) first |
| `missing` | generation writes it, it is not committed | the moved input |
| `orphaned` | an earlier generation wrote it, generation no longer does | the moved input. The fix prints `git rm` |
| `unreadable` | a symlink or not a regular file. Never followed | `hand-edit` |

`generator` means the spec and the committed bytes match the record and this Lockstep still renders different bytes: the kit came from another Lockstep version, or from settings outside the kit. Pin CI to the Lockstep that generated the kit, or regenerate with the one CI runs.

Exit 1 on any drift, on a missing or unparseable `lockstep.lock`, and on a kit without `artifact-manifest.json`. The output ends with the command that fixes the kit, repeating the spec and `--out` you passed. `--report dir` writes `verify.json` and `verify.md` (the table as markdown, which the action appends to the job summary). Paths in reports are relative.

The audit's E3 case, a Harbor kit whose spec gained a nullable `email` and a required `tax_id` without regeneration:

```text
$ lockstep verify
verify: kit . is out of sync with openapi.yaml: 19 of 42 files drifted
  spec      openapi.yaml changed since generation (8bb43dbf29ab -> 30d0ae290d3c)
  lock      stale: regeneration rewrites lockstep.lock (stale, spec changed since generation)

  FILE                    STATE       CAUSE
  README.md               stale       spec changed since generation
  artifact-manifest.json  stale       spec changed since generation
  dist/mcp.d.mts          stale       spec changed since generation
  ...
  sdk.py                  stale       spec changed since generation
  sdk.ts                  stale       spec changed since generation
  src/harbor/__init__.py  stale       spec changed since generation
  surface-manifest.json   stale       spec changed since generation

fix:
  lockstep generate
$ echo $?
1
```

In a kit that is its own project, `lockstep.yaml` is the input you edit, so verify does not compare it as output.

## The action

`action.yml` at the root of this repository. Composite, so it runs in your job on your runner.

| Input | Default | Meaning |
| --- | --- | --- |
| `working-directory` | `.` | Folder that holds `lockstep.yaml` |
| `config` | empty | Project file relative to `working-directory` |
| `verify` | `true` | Run `lockstep verify` |
| `check` | `true` | Run `lockstep check`. Also sets up uv, which the Python checks need |
| `node-version` | `22` | Node for Lockstep |
| `tarball` | empty | Install this Lockstep npm tarball instead: a workspace path, or an https URL |
| `tarball-sha256` | empty | Required for a tarball URL. Checked before install |
| `upload-report` | `true` | Upload `verify.json`, `verify.md`, `check.txt` |
| `report-name` | `lockstep-report` | Artifact name |

Outputs: `version` (installed Lockstep) and `report-dir`.

Install sources, in order:

1. `tarball`, when set. npm resolves the package's four runtime dependencies from the registry at install time; a tarball carries no lockfile.
2. Otherwise the action's own checkout: `pnpm install --frozen-lockfile --prod` with the exact pnpm from `packageManager`, then `tsc`. The commit you pin in `uses:` is the Lockstep that runs. About 20 seconds on a fresh checkout.

The action never installs a package named `lockstep` from npm by name.

`check` still runs when `verify` fails, so one run shows both results.

## Pinning Lockstep

The generated workflow carries `uses: EfeDurmaz16/lockstep@<sha> # lockstep-action`. Like `lockstep.lock`, that pin belongs to you once it is committed: `lockstep generate`, `lockstep verify`, and `lockstep artifact-proof` read it back from `ci/lockstep.yml`, so a kit never drifts because the generator's default pin moved. To move to a newer Lockstep, edit the SHA (a fork's `owner/repo@sha` works too), then run `lockstep generate` with that Lockstep. A tag or branch is not accepted as a pin.

A kit generated without a committed workflow takes the default, `LOCKSTEP_ACTION_SHA` in `src/ci-workflow.ts`. A commit cannot name its own SHA, so a release bumps that constant in a commit that changes nothing else: the pinned commit then renders the same bytes as the one that names it.

## Audit folders

`lockstep audit` writes `ci/lockstep.yml` into its output folder, from the same renderer.

- A live audit of published clients gets the regression workflow: nightly and on dispatch, `lockstep audit` then `lockstep trust` against `LOCKSTEP_BASE_URL` with the token secret, and metadata-only failure evidence. Without a `regressionCi` block it is filled from `lockstep.yaml`: Lockstep from the action, `tokenEnv` from the config, Python from the clients' `pythonRuntime`. With `regressionCi` it uses your repository's own frozen install and Lockstep command, exactly as configured. A malformed `regressionCi` renders the error instead of guessing.
- Any other audit gets the API-repository workflow with `lockstep check` on pull requests and a nightly `lockstep audit`.

`lockstep ci-proof` re-runs the Harbor lie and fix through `lockstep audit` and records the leftover workflow at [experiments/ci/lockstep.yml](../experiments/ci/lockstep.yml):

| Run | Output | Exit |
| --- | --- | ---: |
| Injected Python 0.1.0 lie | [experiments/ci/lie.txt](../experiments/ci/lie.txt) | 1 |
| Fixed Python 0.1.1 | [experiments/ci/pass.txt](../experiments/ci/pass.txt) | 0 |

## Proof

`test/ci-action-run.test.ts` executes the rendered jobs, not their text. Each step, and each step of the composite action, runs under `env -i` with only the system PATH plus what earlier steps appended to `$GITHUB_PATH`, the way a hosted runner starts. Checkout, setup-node, setup-uv, and upload-artifact are simulated by their documented effect; every `run:` step is real.

| Case | Result |
| --- | --- |
| `lockstep verify` with nothing installed | exit 127, the audit's E1 |
| kit `verify` job on a pristine Harbor kit | install, verify, and check pass |
| same job after the E3 spec edit | verify exits 1 with the stale table in the job summary, check still runs |
| kit `nightly` job without `LOCKSTEP_TOKEN` | fails at the secret check |
| kit `nightly` job against a live Harbor server | `lockstep trust` passes, the token is not printed |
| `examples/github` job, kit under `generated/` | passes, then fails after a spec edit |

Removing the PATH export from `action/install.sh` turns the E1 case red with exit 127. `test/ci-workflow.test.ts` checks every rendered workflow and `action.yml` for full-SHA pins, no expressions inside run scripts, `contents: read` by default, and secrets only in scheduled jobs. The rendered workflows pass `actionlint`.

## Limits

- Not yet run on a hosted GitHub runner. The proof above is the same steps in a clean local environment.
- Lockstep is not published to npm. The default install builds from the pinned action checkout.
- The kit workflow assumes the kit is the repository root. A kit under `generated/` uses the API-repository workflow instead.
- `lockstep check` is a sampled check against a reference server generated from the same spec. `verify` is the gate that catches a stale kit; `check` does not.
- To fail CI on predicted breaking changes, add a `lockstep diff --fail-on-predicted` step. Review the unprobed rows before you do that for large dated spec pairs.
