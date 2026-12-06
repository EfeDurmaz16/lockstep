# CI

Lockstep runs in your own GitHub Actions, with your own secrets. Nothing is hosted.

> **Read this first: the action repository is private today.** Every rendered workflow runs `uses: EfeDurmaz16/lockstep@<sha>`. GitHub only resolves an action from a private repository for workflows in that same repository (or, with access granted, in the same organization or enterprise). In any other repository the job fails at "Set up job" with "repository not found", before a step runs. Until the repository (or a public mirror named in `LOCKSTEP_ACTION_REPOSITORY`) is public, an outside repository has one working path: copy `action.yml` and `action/` into the repository, for example under `.github/actions/lockstep/`, reference it as `uses: ./.github/actions/lockstep`, and set the `tarball` input to the Lockstep npm tarball that generated the kit, with its `tarball-sha256` (or `registry` to a registry that holds it). `release/action-export.mjs` writes that copy. Change the `uses:` lines in your `.github/workflows/` copy only: `lockstep verify` reads the kit's `ci/lockstep.yml`, which keeps the official pin, and it would report an edit there.

Two things used to break here, and they decide how the rest works:

1. **A clean runner has no `lockstep`.** The old generated job called it and nothing installed it, so it exited 127. Every rendered workflow now installs Lockstep through the composite action at the root of this repository, pinned to a full commit SHA.
2. **A green check did not mean the SDK was current.** A spec edit without regeneration passed CI while 19 generated files were stale, because `lockstep check` regenerates fresh temporary surfaces and never reads the committed kit. `lockstep verify` is the drift gate that does read it.

## What runs when

| Trigger | Job | Commands | Permissions | Secrets |
| --- | --- | --- | --- | --- |
| pull request, push to the default branch | `verify` | `lockstep verify`, then `lockstep check` | `contents: read` | none |
| nightly (04:23 UTC) and manual dispatch | `nightly` | `lockstep trust --fail-on-auth` (GET only), or `lockstep audit --require-live` where the project declares clients and scenarios | `contents: read` | `LOCKSTEP_TOKEN`, optional `LOCKSTEP_BASE_URL`; in a generated kit, the kit's own variables (`HARBOR_API_KEY`, optional `HARBOR_BASE_URL`) |
| tag `v*` (kit only) | `build`, runtimes, publish | the release jobs described in [generate.md](generate.md) | build `contents: read`; publish adds `id-token: write` only | none, OIDC trusted publishing |

Secrets are read only by scheduled jobs, never by a pull request job. Every action is pinned to a full commit SHA. No run script expands a `${{ }}` expression; values reach scripts through `env`.

A nightly job runs while nobody watches, so it must not go green when it checked nothing. `--fail-on-auth` makes `lockstep trust` exit 1 when any GET is refused with 401 or 403 (a wrong or expired token used to exit 0 with "Live GET failed on 2 paths (401 auth)"). `--require-live` makes `lockstep audit` exit 1 unless it ran in live mode with scenarios and at least one client (an empty project used to print "0 findings, 0 scenarios" and exit 0). Without the flags the same runs still never pass: both commands exit 2 (cannot judge, see `docs/cli.md`) when nothing returned a readable 2xx or nothing was compared; the flags make that case a plain failure, exit 1, with the reason on one line. Every job that audits sets up uv itself, because the audit runs the Python clients, the generated one included, through uv; without uv Lockstep now stops with one line, `uv is not on PATH`, instead of an unhandled `spawn uv ENOENT`.

## Set it up

**The kit is its own repository** (what `lockstep generate` writes, `generate.out: .`): copy `ci/lockstep.yml` to `.github/workflows/lockstep.yml`.

**The API repository holds `lockstep.yaml` and commits the kit under `generate.out`**: copy [`examples/github/lockstep.yml`](../examples/github/lockstep.yml) to `.github/workflows/lockstep.yml`, at the repository root. Do not use the kit's own `ci/lockstep.yml` here: inside the kit folder, `lockstep verify` compares the kit with the kit's own `openapi.yaml` copy, so an edit to the API's real spec stays green there. Run inside such a kit, verify prints a `note:` naming the parent `lockstep.yaml` and the real spec. The example's nightly job runs `lockstep trust` only; when `lockstep.yaml` declares `mode: live`, scenarios, and published clients, add a step after it that runs `lockstep audit --require-live`, after an `astral-sh/setup-uv` step. Or write the pull request step yourself:

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
  with:
    persist-credentials: false
- uses: EfeDurmaz16/lockstep@<commit sha> # lockstep-action
  with:
    working-directory: .   # the folder that holds lockstep.yaml
```

For the nightly job, add `LOCKSTEP_TOKEN` as a repository secret, and `LOCKSTEP_BASE_URL` when the API is not at the spec's server URL. A generated kit's `ci/lockstep.yml` names no Lockstep variable: its secrets are the kit's own credential and base URL variables (`<PREFIX>_API_KEY`, `<PREFIX>_BASE_URL`), and `lockstep trust` reads the token from `api.tokenEnv` in the kit's `lockstep.yaml`. Do not print them and do not put them in `lockstep.yaml`. When the spec declares auth, the nightly job fails with `set GitHub secret <name>` until the secret exists.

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
| `untracked` | under `dist/` or `src/<package>/`, which generation owns, but generation never wrote it. It would ship in the package | `hand-added`. The fix prints `git rm`. `__pycache__` and `.DS_Store` are ignored |
| `unreadable` | a symlink or not a regular file. Never followed | `hand-edit` |

Two more causes concern `ci/lockstep.yml`. `action-pin`: the Lockstep action pin changed since generation; `lockstep generate` records the new pin. `untrusted-action`: the pin names a repository other than `EfeDurmaz16/lockstep`. That workflow's nightly job holds `LOCKSTEP_TOKEN`, so such a pin is never kept: regeneration writes the Lockstep pin back, and verify lists the file with both pins.

The record also names who generated the kit: `artifact-manifest.json` holds `generator: { name, version, contract, commit, tree }`. The action installs exactly that generator (see "The action" below), and verify names both builds when they differ.

`generator` means the spec and the committed bytes match the record and this Lockstep still renders different bytes. When the record names another version, the kit came from that Lockstep: pin CI to it, or regenerate with the one CI runs. When it names the same version, either the kit came from a Lockstep build at another commit, or the files and `artifact-manifest.json` were edited together; the record is not signed, so verify cannot tell those apart and says so.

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

`action.yml` at the root of this repository. Composite, so it runs in your job on your runner. It is thin: two Node scripts with no dependencies (`action/resolve.mjs`, `action/run.mjs`), and nothing is installed for the action itself.

| Input | Default | Meaning |
| --- | --- | --- |
| `working-directory` | `.` | Folder that holds `lockstep.yaml`, or the kit itself |
| `config` | empty | Project file relative to `working-directory` |
| `verify` | `true` | Run `lockstep verify`. Exactly `true` or `false`; any other value (`yes`, `True`, `1`) fails the job instead of skipping the gate |
| `check` | `true` | Run `lockstep check`. Also sets up uv, which the Python checks need. Exactly `true` or `false` |
| `node-version` | `22` | Node for Lockstep |
| `source` | `registry` | `registry`: fetch the generator the kit records from `registry`. `tarball`: use the `tarball` input |
| `registry` | `https://registry.npmjs.org` | npm registry the generator comes from |
| `package` | `lockstep` | npm name of the generator |
| `version` | empty | Install this version instead of the recorded one (for tests). The tree compare is then skipped with a warning |
| `tarball` | empty | Install this Lockstep npm tarball instead of the registry's copy: a workspace path, or an https URL. Its tree must still match the kit's record |
| `tarball-sha256` | empty | Required for a tarball URL. Checked before install |
| `upload-report` | `true` | Upload `verify.json`, `verify.md`, `check.txt`. Exactly `true` or `false` |
| `report-name` | `lockstep-report` | Artifact name |

Outputs: `version` (the installed Lockstep, the one the kit records), `commit` (the generator's build commit when the kit records one) and `report-dir`.

How the install step decides what runs:

1. It reads the kit's `artifact-manifest.json` (in `working-directory`, or in the project's `generate.out`). Format 2 records the generator: `{ name, version, contract, commit, tree }`.
2. It fetches that version's packument from `registry`, downloads the tarball it names (same origin only) and checks the registry's sha512 integrity digest. With `tarball`, it checks `tarball-sha256` instead.
3. It unpacks the tarball, checks the package name and version, and recomputes the generator tree digest: sha256 over `package.json` and every file under `dist/src`, the same function `src/generator-identity.ts` uses. When it differs from the kit's record, the step fails with one line that names both digests:

```text
::error title=Lockstep install::refused: lockstep@0.3.0 from https://registry.npmjs.org (integrity sha512 checked) has generator tree sha256:915f..., but the kit records sha256:767b...
```

4. It installs the checked tarball with `npm install --ignore-scripts --omit=dev`, checks the installed tree again, writes a `lockstep` wrapper and adds it to `PATH`.

So an old kit keeps installing the Lockstep that generated it, whatever the registry's latest is, and its workflow is never edited to move a generator pin. A kit generated by a development build (version `0.0.0-dev`) runs only with an action checkout whose own built tree equals the record; anything else is refused, because no registry holds that build.

`check` still runs when `verify` fails, so one run shows both results.

## Pinning the action

The generated workflow carries `uses: EfeDurmaz16/lockstep@<sha> # lockstep-action`. The pin names the commit that holds the thin action, not a generator: the generator comes from the kit's record. The action changes rarely, so the pin rarely moves. Like `lockstep.lock`, a committed pin belongs to you: regeneration reads it back from `ci/lockstep.yml`. A tag or branch is not accepted, and only a pin into `EfeDurmaz16/lockstep` (`LOCKSTEP_ACTION_REPOSITORY`) is kept.

A kit generated without a committed workflow takes `LOCKSTEP_ACTION_SHA` in `src/ci-workflow.ts`. That commit must hold the same `action.yml` and `action/*.mjs` as this tree. A commit cannot name its own SHA, so an action change lands first and a follow-up commit bumps the constant to it.

`scripts/action-pin-parity.mjs` simulates the first CI run of a fresh kit and checks the pin:

1. Packs this tree with `release/pack.mjs` (the release path, with `build-info.json` and the tree digest).
2. Generates fixture kits with the packed build (Harbor, Widget, Customer, Jikan, the Linear GraphQL schema, the Polar slice).
3. Serves the tarball from a loopback recording server (`src/wirekit`) that answers as an npm registry.
4. Runs `action/resolve.mjs` and `action/run.mjs verify` under `env -i` for each kit, with only node and the system tools on PATH.
5. Serves a tarball with one `dist/src` file changed under the same version and checks that the install refuses it, naming both digests.
6. Compares the action files at `LOCKSTEP_ACTION_SHA` with this tree.

```text
$ node scripts/action-pin-parity.mjs
  examples/harbor/openapi.yaml                 in sync
  ...
  tampered tarball (one dist/src file changed) refused
all 6 first CI runs are green with the generator each kit records, the tampered tarball is refused, and the pin holds this action
```

`--source <dir>` packs another folder, `--tarball <tgz>` reuses a packed tarball, `--spec <file>` (repeatable) replaces the fixtures.

`release/action-export.mjs --out <dir>` writes the action as a standalone tree (the three files, LICENSE, a README and ACTION-SHA256SUMS) for a public action repository. Nothing is pushed.

## Audit folders

`lockstep audit` writes `ci/lockstep.yml` into its output folder, from the same renderer.

- A live audit of published clients gets the regression workflow: nightly and on dispatch, uv, then `lockstep audit --require-live` and `lockstep trust --fail-on-auth` against `LOCKSTEP_BASE_URL` with the token secret, and metadata-only failure evidence. Without a `regressionCi` block it is filled from `lockstep.yaml`: Lockstep from the action, `tokenEnv` from the config, Python from the clients' `pythonRuntime`. With `regressionCi` it uses your repository's own frozen install and Lockstep command, exactly as configured. A malformed `regressionCi` renders the error instead of guessing.
- Any other audit gets the API-repository workflow with `lockstep check` on pull requests and a nightly `lockstep audit --require-live` (after uv) when its `lockstep.yaml` declares scenarios and clients, or a nightly `lockstep trust --fail-on-auth` when it does not.

`pnpm bench lab ci-proof` (a lab instrument in a checkout) re-runs the Harbor lie and fix through `lockstep audit` and records the leftover workflow at [experiments/ci/lockstep.yml](../experiments/ci/lockstep.yml):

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
| kit `nightly` job without its credential secret | fails at the secret check |
| kit `nightly` job against a live Harbor server | `lockstep trust` passes, the token is not printed |
| `examples/github` job, kit under `generated/` | passes, then fails after a spec edit |
| kit `verify` job with `verify: "yes"` or `check: "True"` | fails at install with `must be exactly true or false` |

`test/ci-nightly-run.test.ts` executes the nightly jobs the same way, against a live Harbor server:

| Case | Result |
| --- | --- |
| audit folder nightly (`experiments/ci/lockstep.yml` shape) | uv set up, `Harbor: 0 findings, 13 scenarios, mode live` |
| default regression plan, only the generated client is Python | uv set up, the live-http job passes |
| kit nightly with a rejected token | `lockstep trust` exits 1: `GET probes were refused (401/403)` |
| `examples/github` nightly on a project with no clients or scenarios | no step passes on `0 scenarios` |
| `lockstep audit` with node but no uv on PATH | exit 2 (cannot judge), `uv is not on PATH`, no unhandled error event |
| `lockstep audit --require-live` on an empty project | exit 1, `audit checked nothing` |

`test/action-install.test.ts` runs `action/resolve.mjs` under `env -i` against a loopback registry on a real socket: it installs the version the kit records (not the registry's latest), refuses a tree the kit does not record with one line naming both digests, refuses a download that fails the registry's integrity digest, a version the registry does not hold and a format 1 record, finds the kit under `generate.out`, and refuses the bad tarball inputs (a non-https URL, a URL without its SHA-256, a malformed or mismatched SHA-256, a tarball of another package) before anything lands on PATH.

`test/ci-workflow.test.ts` checks every rendered workflow and `action.yml` for full-SHA pins, no expressions inside run scripts, `contents: read` by default, secrets only in scheduled jobs, `timeout-minutes` on every job, `persist-credentials: false` on every checkout, and that the action scripts import Node built-ins only. `.github/workflows/security.yml` runs actionlint and zizmor (0 High, 0 Medium) over this repository's workflows and over every rendered workflow.

## Limits

- Not yet run on a hosted GitHub runner. The proof above is the same steps in a clean local environment. The action repository is private (see the top of this page), so only a workflow in that repository could run it today.
- Lockstep is not published to npm yet, so the default `registry` source has nothing to fetch. Until it is, pass `registry` (a private registry that holds the release) or `tarball` with `tarball-sha256`.
- The kit workflow assumes the kit is the repository root. A kit under `generated/` uses the API-repository workflow instead.
- `lockstep check` judges the kit it is given against the spec, by default on a stand-in that answers from the same spec. `verify` is the gate that catches a stale kit; `check` judges the built modules and does not compare them with a fresh generation.
- To fail CI on predicted breaking changes, add a `lockstep diff --fail-on-predicted` step. Review the unprobed rows before you do that for large dated spec pairs.
