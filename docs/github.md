# GitHub integration

Three commands run inside your own GitHub Actions. Nothing is hosted by
Lockstep and nothing leaves your runners except calls to the GitHub REST API.

| Command | When | What it leaves on GitHub |
| --- | --- | --- |
| `lockstep pr-check` | a pull request edits the spec | one comment on the pull request, one check run, annotations on the spec lines, a job summary |
| `lockstep bump` | before a release | nothing. It sets `publish.version` and writes `CHANGELOG.md` locally |
| `lockstep sync` | the spec lands on the default branch | one pull request per generated SDK repository, one issue per hand-written SDK repository |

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
| Contents | read and write | read the current kit; write the tree, commit and `lockstep/sync-<id>` branch |
| Pull requests | read and write | find, open and edit the fix pull request (generated SDKs) |
| Issues | read and write | find, open, edit and close the issue (hand-written SDKs) |
| Workflows | read and write | only if the fleet file sets `allowWorkflows: true` |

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

It compares the spec to its version at the merge base with `--base` and reports:

- each change, with the spec line that caused it and one sentence on what breaks;
- per surface (TypeScript, Python, Go, CLI, MCP): methods added, removed or
  changed, the files that regenerate, and the version bump;
- docs lines that call a changed operation, in the generated README and
  quickstarts and in your own docs folders (`--docs dir`, or `docs:` in the
  fleet file);
- for each hand-written SDK in the fleet file, where the change lands in its code.

The verdict:

| `--fail-on` | Fails when |
| --- | --- |
| `breaking` (default) | the diff has a breaking change |
| `observed` | a predicted break also failed against a reference server built from the new spec (needs `--observe`) |
| `never` | never. The comment is still posted |

A failing verdict passes once a human accepts it: add the label
`lockstep:breaking-ok` to the pull request and rerun, or pass `--allow-breaking`.
The comment then reads "accepted" and the annotations drop from error to warning.

When there is no earlier spec to compare (the file is new, or no base was
given), the check is neutral with the title "No base spec to compare". It is
never green. A spec moved on this branch is followed to its old path: by git's
rename detection, or, when the move also rewrote the file, by the one deleted
file with the same name.

Exit code: 1 when failing, 0 otherwise (also when neutral), 2 on a usage error.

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
lockstep bump openapi.yaml --base v1.4.0            # prints the decision and the changelog entry
lockstep bump openapi.yaml --base v1.4.0 --write    # sets publish.version, writes CHANGELOG.md
lockstep generate                                    # rebuilds the kit at the new version
```

| The diff has | Bump at 1.0.0 or later | Bump below 1.0.0 |
| --- | --- | --- |
| a breaking change | major | minor |
| a new operation, field, enum value or error status | minor | patch |
| any other change to generated code | patch | patch |
| nothing that changes generated code | none | none |

The bump is decided per SDK: a change that leaves one SDK's generated code
byte-identical does not release that SDK. A kit publishes its SDKs under one
version, so the kit takes the highest.

A version with a pre-release suffix (`1.0.0-rc.1`) is not bumped. Set
`publish.version` by hand.

The version is bumped from the base side, not from the working tree, so
`bump --write`, `generate`, `bump --write` moves the version once:

1. With `--base <git ref>`: the kit's `release-manifest.json`, else
   `publish.version` in `lockstep.yaml`, as they were at the merge base.
2. Otherwise, the newest `CHANGELOG.md` section, when an earlier bump of the
   same base spec wrote it. Each section `bump` writes carries a hidden line
   with the version it was measured from and a digest of the base spec.
3. Otherwise the working tree, for a first bump.

When the result is already in place, `bump --write` says "Already bumped" and
writes nothing. When the diff grows on the same branch (an additive change
becomes breaking), the bump is measured from the same base again, and the
section from the earlier bump, which never shipped, is replaced.

The changelog entry has no date, so the same diff always gives the same bytes.
`CHANGELOG.md` written by `bump` starts with `<!-- lockstep:changelog -->`.
`lockstep generate` and `lockstep artifact-proof` keep a file that starts with
that line and treat it as an input. A `CHANGELOG.md` without the line is
regenerated as before.

## Fix pull requests and issues

`sync` needs a fleet file that lists the SDK repositories. It looks for
`.lockstep/fleet.yml`, or takes `--fleet <file>`.

```yaml
# .lockstep/fleet.yml
sdks:
  - id: sdk                    # part of the branch name and of the markers. Do not rename it
    repo: acme/acme-sdk
    kind: generated            # default
    path: .                    # folder in that repository that holds the kit
    # base: main               # default: the repository's default branch
    # branch: lockstep/sync-sdk
    # include: ["sdk.py", "src/**", "pyproject.toml"]   # sync only some kit files
    # draft: true
    # allowWorkflows: true     # allow writing under .github/workflows
  - id: python
    repo: acme/acme-python
    kind: handwritten
    language: python           # typescript, python or go: which files to scan
    checkout: sdks/acme-python # a local checkout, relative to the repository root
    # labels: [lockstep]
docs:
  - docs                       # folders of Markdown scanned for affected examples
```

```sh
lockstep sync openapi.yaml                       # dry run
lockstep sync openapi.yaml --write               # send
lockstep sync openapi.yaml --only sdk --write    # one SDK
```

### Generated SDK repositories

For each one, `sync`:

1. Reads the repository at its base branch: the spec it was last generated
   from, its version, its changelog, its `lockstep.lock`, and the list of files
   the last generation owned.
2. Regenerates the kit from the current spec. If nothing differs, it stops.
3. Diffs the old spec against the new one, bumps the version, and writes the
   changelog entry.
4. Writes one commit on top of the base branch tip, on `lockstep/sync-<id>`,
   and opens or updates the pull request. The body lists every change in a
   sentence, the version bump, the files by SDK, and a link to the spec change.

What it refuses to do, and says so with exit code 1:

| Situation | What happens |
| --- | --- |
| The sync branch has a commit Lockstep did not write | Blocked. It will not overwrite a human's commit. Move the commit, or pass `--force-branch`. A merge of the base branch into the sync branch (GitHub's "Update branch" button) is not a human's commit and does not block |
| The sync branch moved between reading it and writing | Refused before any write. Nothing is overwritten. Rerun to plan against the new tip |
| The pull request for this exact change was closed without merging | Blocked. It is not reopened. A later spec change opens a new one |
| The repository is too large to list in one request | Refused, because stale generated files could be missed |
| A kit path falls under `.github/workflows/` | Left out and named in the pull request body, unless `allowWorkflows: true`. That holds for deleting a workflow the kit stopped emitting too |

A file the previous generation owned and the new one no longer emits is deleted
in the same commit. Files Lockstep never generated are not touched.

The branch is moved before the pull request is created. If a run dies between
the two, the next run finds the branch, sees its own commit, and opens the
pull request.

### Hand-written SDK repositories

`sync` reads the checkout and looks for each operation's route as a string,
with the HTTP method next to it. It then opens or updates one issue with:

- calls to operations the spec removed, with file and line;
- changes this SDK must follow: for an operation the SDK calls, each spec
  change that reaches code the SDK owns, with file, line, the enclosing
  function, and one sentence per change, as a checkbox;
- operations in the spec that the SDK never calls, with the closest existing code.

A change is listed only where the SDK models what changed: an enum value it
still spells, a field it declares without null, a type it defines that lacks a
new or newly required field. An SDK that passes request and response bodies
through untyped has nothing to change for a new required field, so that is
not listed. A change to the operation itself (status, auth, deprecation) is
always listed.

The issue tracks the SDK, not one push. Changed and removed items are kept in
a hidden line of the issue body and merged with each run's spec diff, so a
push that does not touch the spec, or a run with no base, keeps them. An item
leaves the list when:

- the scan shows the code handles it (the field now allows null, the type now
  declares the field, the enum value is gone, the call to a removed operation
  is gone), or
- a human ticks its box in the issue. One tick resolves the change under every
  operation that listed it.

The issue is closed only when nothing is left: no open item and no missing
operation. An empty spec diff alone never closes it. `sync` prints what it
carried and what it resolved, and why.

If the repository has more open issues than `sync` will read (1000) and none
is the Lockstep issue, it refuses to open one, because it could be a duplicate.

Limits of the scan: it is a text search, not a parser. It reads a route
written as one literal (`"/v1/customers"`, `f"/v1/customers/{id}"`,
`` `/v1/customers/${id}` ``), with a base URL in front of it
(`f"{base_url}/v1/customers"`), or with the last id added on
(`"/v1/customers/" + id`). A route assembled by a helper function
(`f"{inbox_path(id)}/threads"`) is not followed, so that operation shows as
missing when it is not. A route is never credited to a shorter one that it
ends with: `/threads/{id}/emails` is not `/emails`. Comments, Python
docstrings and `/* */` blocks are skipped. Only TypeScript or JavaScript,
Python and Go files are read. Without `checkout:` the issue lists the changes
with no file and line.

Checked on resend 2.51.0 (Python, hand-written) against its 142-operation
spec: 109 operations found, every sampled file and line correct.

### Dry run output

A dry run writes to `--out` (default `.lockstep/sync`):

| File | Content |
| --- | --- |
| `<id>.patch` | the change as a unified diff. `git apply` accepts it in the SDK repository |
| `<id>.pr.md` | the pull request title and body |
| `<id>.issue.md` | the issue title and body |
| `plan.json` | the action per SDK and the write requests that would be sent |

With a token, a dry run reads the SDK repositories, so the plan says "would
update #12" or "already carries this change". Without one it compares against
the kit that `--base` generates and says that GitHub was not read.

Workflow for the spec repository:

```yaml
name: Sync SDKs
on:
  push:
    branches: [main]
    paths: [openapi.yaml]
permissions:
  contents: read
jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          fetch-depth: 0   # the commit before the push must be present to read the old spec
          persist-credentials: false
      # Only for hand-written SDKs:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          repository: acme/acme-python
          path: sdks/acme-python
          token: ${{ secrets.LOCKSTEP_GITHUB_TOKEN }}
          persist-credentials: false
      # Install the lockstep CLI here. See docs/install.md.
      - run: lockstep sync openapi.yaml --write
        env:
          LOCKSTEP_GITHUB_TOKEN: ${{ secrets.LOCKSTEP_GITHUB_TOKEN }}
```

On a `push` event `sync` compares the spec against the commit before the push
(`github.event.before`), so no `--base` is needed. Outside a push, pass
`--base <git ref>` or `--base-spec <file>`. When there is no base, or the
commit before the push is not in a shallow checkout, `sync` says so: it cannot
list what this push changed, and it keeps the items already open on each
hand-written SDK's issue. Generated SDKs do not need a base: their pull request
is built from the spec the SDK repository was last generated from.

## Rehearsing without GitHub

`examples/harbor/fleet.yml` lists one generated SDK and the two hand-written
Harbor clients under `examples/harbor/clients`. With no token set, every
command plans offline and sends nothing:

```sh
pnpm build
cd examples/harbor
node ../../dist/src/cli.js pr-check openapi-v2.yaml --base-spec openapi.yaml --fleet fleet.yml
node ../../dist/src/cli.js sync openapi-v2.yaml --base-spec openapi.yaml --fleet fleet.yml --out /tmp/harbor-sync
```

`src/github/fake.ts` is an in-memory GitHub API that records every request.
The tests run against it, and you can too:

```sh
node dist/src/github/fake.js 4010 acme/acme-sdk
GITHUB_API_URL=http://127.0.0.1:4010 LOCKSTEP_GITHUB_TOKEN=local lockstep sync openapi.yaml --write
```

`GITHUB_API_URL` also points the commands at GitHub Enterprise Server.
Requests pin `X-GitHub-Api-Version: 2022-11-28`.

## Not covered yet

- A hosted GitHub App. Everything here runs in your Actions with your token.
- Reading a hand-written SDK through the API. It needs a local checkout.
- A regression-test pull request for hand-written SDKs. Only the issue is opened.
- Closing a stale sync pull request when the spec change is reverted.
