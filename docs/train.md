# The release train: `lockstep sync`

`lockstep sync` keeps every repository that follows one API spec up to date. It reads one ChangeSet for the spec
change (the same one `pr-check` and `bump` print), then, per target:

- a **generated** target gets one rolling pull request on the branch `lockstep/<id>`, updated in place;
- a **hand-written** target gets one issue, updated in place.

A rerun with the same spec sends no write. Every run is a dry run unless `--write` is passed.

## The train file

`.lockstep/train.yml` in the API repository:

```yaml
schema: lockstep.train/v1
spec: ../openapi.yaml            # optional; default: the spec the command is given
targets:
  - id: acme-node                # the branch is lockstep/acme-node
    kind: sdk                    # sdk, cli, mcp or docs
    language: ts                 # picks the package decision of an sdk target
    repo: acme/acme-node
    path: .                      # the kit's folder inside the repository
    ownership: generated-with-custom
    versionPolicy: independent   # kit or independent
    include: ["sdk/**", "*.json"] # optional: kit paths this target takes
  - id: acme-go-hand
    kind: sdk
    language: go
    repo: acme/acme-go
    ownership: handwritten
    checkout: ../acme-go         # a local checkout, read for the file and line of each call
    labels: [lockstep]
```

| Key | Meaning |
| --- | --- |
| `ownership: generated` | the branch holds the kit as Lockstep generates it. A hand edit in the repository is overwritten, and the pull request lists it. |
| `ownership: generated-with-custom` | sealed hand edits (`.lockstep/custom.json`, see docs/custom-code.md) are kept or merged; a conflict is left in the file and listed in the pull request. |
| `ownership: handwritten` | Lockstep never edits the code; it keeps one issue. |
| `versionPolicy: kit` | the target moves by the highest level of the kit's packages. |
| `versionPolicy: independent` | the target moves by its own package's level (its language's SDK, or its CLI or MCP package), from its own `.lockstep/release.json`. |

A legacy `.lockstep/fleet.yml` (the old sync's file) is still read: each generated SDK becomes an `sdk` target with
`ownership: generated` and `versionPolicy: independent`; each hand-written SDK a `handwritten` target. A notice
says to move it. `allowWorkflows` and `docs` are not read.

## What a generated target's pull request holds

The train lists the repository tree once and compares each file's git blob with the blob the target's
`artifact-manifest.json` recorded, so an unedited file is never downloaded. It regenerates the kit from the new spec at
the target's next version and writes `.lockstep/release.json` with the new entry. CHANGELOG.md and MIGRATION.md are
rendered from that release state. The pull request body says the version move, what changed, the hand edits kept,
the conflicts, and the files.

## Rules the train never bends

- It writes only to a branch under `lockstep/`. A legacy `branch:` outside it is refused before any request.
- It never writes under `.github/workflows`. A target whose changes would is blocked before any write.
- One open pull request per target, found by its marker. A pull request a human closed for the same change is not
  reopened.
- Every commit on the branch is Lockstep's: the branch is moved to one new commit on the base tip.
- A human commit on the branch, base not moved: one commit is added on top of it; the human's change is kept.
- A human commit on the branch and the base moved: blocked, and one comment asks the owner to merge the base branch
  into the pull request branch. `--force-branch` recreates the branch from the base instead.
- A repository with no `artifact-manifest.json` is blocked: run `lockstep generate` there and commit the kit first.

## Hand-written targets

The SDK checkout is read by Lockstep's SDK reader and joined to the spec. Each operation a breaking or warning cause
reaches is one checkbox, with the file and line of every call the SDK makes to it. The list is carried in the
issue from run to run; an item leaves when someone ticks it, or when the SDK shows it done (it no longer calls a
removed operation). The issue is closed when nothing is left. Without a checkout the items carry no file and line.

## Exit codes

0: every target planned (and sent with `--write`). 1: a target is blocked or failed; the others still ran. 2: a
bad argument, no train file, or the wire engine refused or failed.
