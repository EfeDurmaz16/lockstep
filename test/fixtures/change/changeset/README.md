# ChangeSet fixtures

Hand-built `lockstep.changeset/1` objects. The renderers under `src/change/render` are tested from
these files only, never from a live diff.

How they were built (`build.mjs`, run with `node test/fixtures/change/changeset/build.mjs` after
`pnpm build`):

- Wire rows and their text are the recorded oasdiff v1.38.0 rows in `../oasdiff/recorded`, unchanged.
  Rows of one single with one rule become one cause. Severity is the oasdiff level (error high, warning
  medium, info info) with design-pr8 3.4 deviation (a): a response enum or union that widens is medium.
- Owners, locations, spec lines and cause ids are set by hand in the script.
- Packages, surface changes, files and approvals are written by hand. Decisions, the API verdict, the
  kit and the verdict are computed by `src/change/decide.ts` and were read through by hand.

| File | What it holds |
| --- | --- |
| `acme.json` | The 23 changes the old `lockstep diff` listed for the combined Acme pair (`acme.diff.json`), each from the single that plants it, plus the second row of T04 and T20 (25 causes). No oasdiff output of the combined pair was recorded, so this is not the full combined diff. SDK packages have no surface ledger yet: wire-only decisions, marked unproven. |
| `acme.labels.json` | Old change id to cause id, and the side of the wire the change is on. Regrade 4.5 names the five the old sentence table got wrong (C08, C03, C21, C07, C20). |
| `no-change.json` | Empty wire, surface and files: the only fixture that may say "No API change". |
| `docs-only.json` | No wire or signature change, two generated files move. |
| `reduced.json` | The native engine with reduced coverage and one additive change: neutral, not success. |
| `pre-one.json` | Packages at 0.3.1, a required query parameter approved by label, a CLI surface change: required major, version 0.4.0. |
| `go-major.json` | A removed request field the Go SDK breaks on, proven by a witness line, module path without `/v2`: the gate fails. |
| `go-major.witness.json` | The base and head witness programs for `go-major.json`, for the migration notes. |
