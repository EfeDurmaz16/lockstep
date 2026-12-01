# GitHub integration

Three commands run inside your own GitHub Actions. Nothing is hosted by
Lockstep and nothing leaves your runners except calls to the GitHub REST API.

| Command | When | What it leaves on GitHub |
| --- | --- | --- |
| `lockstep pr-check` | a pull request edits the spec | one comment on the pull request, one check run, annotations on the spec lines, a job summary |
| `lockstep bump` | before a release | nothing. It writes `.lockstep/release.json` in the kit; `lockstep generate` renders `CHANGELOG.md` from it |
| `lockstep sync` | the spec lands on the default branch | one rolling pull request per generated target on `lockstep/<id>`, one issue per hand-written target (see docs/train.md) |

Read this first:

- **Every command is a dry run until you pass `--write`.** A dry run prints the
  plan and the exact write requests it would send, and sends none of them.
- **A rerun never duplicates.** The comment, the check run, the pull request
  and the issue are found again by a hidden marker and edited in place. When
  what is already there says the same thing, nothing is sent.
- **Only its own objects are edited.** A comment or issue is adopted when it
  carries the marker and this token wrote it: the same login for a personal
  access token, a Bot account for a GitHub App or the Actions `GITHUB_TOKEN`
  (which cannot name itself). A person who pastes the marker into a comment or
  an issue does not get it edited or closed.
- **Only reads are retried.** A write that failed is not sent again by the same
  run, because it may have landed. Run the command again: it reads what exists
  first and continues from there.
- **The token is sent in one header and printed nowhere.** Error text returned
  by GitHub is scrubbed of it before it is shown.
- **Hand-written code is never edited.** For an SDK Lockstep did not generate
  it opens an issue with file and line. It does not guess a fix.
- **Nothing is written under `.github/workflows`.** A sync target whose change
  would touch a workflow file is blocked before any write.

## Permissions

`pr-check` runs in the spec repository with the default `GITHUB_TOKEN`:

| Permission | Why |
| --- | --- |
| `contents: read` | check out the spec and read its base version |
| `pull-requests: write` | create and edit the comment on the pull request |
| `checks: write` | create and edit the `Lockstep API change` check run |
| `security-events: write` | only if you upload the SARIF file to code scanning |

`sync` writes to other repositories. The default `GITHUB_TOKEN` cannot do
that: GitHub limits it to the repository that contains the workflow. A pull
request opened with it also does not start workflows in the usual way, so the
SDK's own CI would not run on the fix. Use a GitHub App installation token or
a fine-grained personal access token, stored as a secret and passed as
`LOCKSTEP_GITHUB_TOKEN`. On each SDK repository it needs:

| Repository permission | Access | Why |
| --- | --- | --- |
| Metadata | read | find the default branch |
| Contents | read and write | read the current kit; write the tree, commit and `lockstep/<id>` branch |
| Pull requests | read and write | find, open and edit the fix pull request (generated SDKs) |
| Issues | read and write | find, open, edit and close the issue (hand-written SDKs) |

`LOCKSTEP_GITHUB_TOKEN` is used when set, otherwise `GITHUB_TOKEN`. Without
either, commands still run: they plan offline and say that GitHub was not read.

Pull requests from forks get a read-only token. `pr-check` then prints that the
comment was not written, still writes annotations and the job summary, and
still exits by the verdict.

## Spec pull request check

```sh
lockstep pr-check openapi.yaml --base origin/main            # dry run, prints the comment
lockstep pr-check openapi.yaml --base origin/main --write    # posts it
```

It compares the spec to its version at the merge base with `--base` (or the file
`--base-spec` names) and builds the same ChangeSet `lockstep diff` prints. It reports:

- each wire change, grouped into causes with a stable fingerprint, on the spec
  line that caused it, with the engine's sentence;
- the CLI and MCP symbols each cause changes, and the version each package needs;
- whether the kit's `.lockstep/release.json` already proposes that version.

The wire engine is oasdiff 1.38.0, pinned by sha256 and downloaded once. When it
cannot be had, the native differ runs, the comment says REDUCED WIRE COVERAGE,
and a run that would pass exits 3 with a neutral check. `--engine native` chooses
the native differ on purpose. `--offline` never downloads.

The verdict:

| `--fail-on` | Fails when |
| --- | --- |
| `breaking` (default) | the diff has a breaking change |
| `observed` | a predicted break also failed against a reference server built from the new spec (needs `--observe`) |
| `never` | never. The comment is still posted |

A failing verdict passes once a human accepts it. For one run: add the label
`lockstep:breaking-ok` to the pull request and rerun (the labels are read from
GitHub, so a label added after the event counts), or pass `--allow-breaking`.
For good: `lockstep pr-check --approve <fingerprint> --reason <text>` writes an
entry to `lockstep-baseline.json` (`--expires YYYY-MM-DD`, `--ticket id`), which
you commit. An approved cause no longer fails the check.

When there is no earlier spec to compare (the file is new, or no base was
given), the check is neutral with the title "No base spec to compare". It is
never green. A spec moved on this branch is followed to its old path: by git's
rename detection, or, when the move also rewrote the file, by the one deleted
file with the same name.

Exit code: 1 when failing, 0 otherwise (also when neutral with no base), 3 when it would pass only on the reduced native fallback, 2 on a usage error, an engine refusal or failure, or a GitHub API that does not answer within 20 seconds.

Outputs besides the comment:

| Output | How |
| --- | --- |
| Annotations on the spec file | printed as workflow commands when `GITHUB_ACTIONS=true`. GitHub shows 10 per level per step, so Lockstep stops at 10 and says how many were cut |
| Job summary | appended to `$GITHUB_STEP_SUMMARY` |
| SARIF 2.1.0 | `--sarif lockstep.sarif`, or `--out dir` |
| JSON | `--json`, or `pr-check.json` under `--out dir` |
| Check run | `Lockstep API change`, on the pull request head commit, with `--write` |

Workflow for the spec repository:

```yaml
name: API change
on:
  pull_request:
    paths: [openapi.yaml]
permissions:
  contents: read
jobs:
  pr-check:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write   # the pull request comment
      checks: write          # the check run
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          fetch-depth: 0   # the base commit must be present to read the old spec
          persist-credentials: false
      # Install the lockstep CLI here. See docs/install.md.
      - run: lockstep pr-check openapi.yaml --write
        env:
          GITHUB_TOKEN: ${{ github.token }}
```

In a `pull_request` run the repository, the pull request number, the base
commit and the labels are read from the event, so no flags are needed. Outside
Actions pass `--base`, and `--repo owner/name --pr N` to post.

One comment is kept per spec file, so a repository with two specs gets two
comments that do not overwrite each other.

## Version bump and changelog

```sh
lockstep bump openapi.yaml --base v1.4.0            # prints the decision per package and for the kit
lockstep bump openapi.yaml --base v1.4.0 --write    # records the release in .lockstep/release.json
lockstep generate                                    # renders CHANGELOG.md and MIGRATION.md from the record
```

| The change | Bump at 1.0.0 or later | Bump below 1.0.0 |
| --- | --- | --- |
| breaks a caller | major | minor |
| adds an operation, a field, an enum value or an error status | minor | patch |
| any other change to generated code | patch | patch |
| nothing that changes generated code | none | none |

A required level is decided per package (TypeScript, Python, Go, CLI, MCP). A kit
publishes its packages under one version, so the kit takes the highest. Until the
language lanes land, the TypeScript, Python and Go levels come from the wire
change alone and are marked unproven. A pre-release version moves the way
`npm version` moves it (`1.0.0-rc.1` with a major gives `1.0.0`).

The record is keyed by the base and head spec digests. A second `bump --write` on
the same pair says "Already bumped" and writes nothing; when the change on the
branch grows, the unshipped entry is replaced in place. `generate --previous` is
retired: it prints that it was not read and points here.

## Release train: pull requests and issues in SDK repositories

`lockstep sync` is the release train. Its file, its rules and its exit codes are
in docs/train.md. A legacy `.lockstep/fleet.yml` is still read, with a notice to
move it to `.lockstep/train.yml`.

## Rehearsing without GitHub

With no token set, `pr-check` and `sync` plan offline and send nothing:

```sh
pnpm build
cd examples/harbor
node ../../dist/src/cli.js pr-check openapi-v2.yaml --base-spec openapi.yaml
node ../../dist/src/cli.js sync openapi-v2.yaml --base-spec openapi.yaml --fleet fleet.yml --out /tmp/harbor-sync
```

`canary/run.mjs` runs the whole loop (generate, verify, pr-check, bump, sync and a
verify of the rolling pull request) against a GitHub REST fake on a loopback
socket; see canary/README.md. The tests use the fake in `test/helpers/github-fake.ts`;
nothing in src ships a fake.

`GITHUB_API_URL` also points the commands at GitHub Enterprise Server.
Requests pin `X-GitHub-Api-Version: 2022-11-28`.

## Not covered yet

- A hosted GitHub App. Everything here runs in your Actions with your token.
- Reading a hand-written SDK through the API. It needs a local checkout.
- A regression-test pull request for hand-written SDKs. Only the issue is opened.
- `sync --adopt`: a repository with no `artifact-manifest.json` is blocked until a kit is generated and committed there.
- Closing a stale sync pull request when the spec change is reverted.
