# bench

The private instrument that grades Lockstep. It is a pnpm workspace package (`@lockstep/bench`) with
no dependencies of its own, built into `dist/bench` by `pnpm build:bench`, and never shipped.

```sh
pnpm build && pnpm build:bench
pnpm bench stage            # stage tier: at most 5 minutes; the scorecard of all 15 areas
pnpm bench merge --record   # merge tier: at most 20 minutes; appends a run entry to the ledger
pnpm bench grade --area ts-sdk
pnpm bench selftest [--area a] [--id x]
pnpm bench lint
pnpm bench ledger verify|show|accept --row id --from s --to s --why text --by name
pnpm bench guard --base <ref> [--pr N]
pnpm bench lab <command>    # lab instruments moved out of the lockstep CLI
pnpm bench journey [--id J03]   # the stranger journeys J01 to J05 through the CLI under test
pnpm bench replay           # the three campaign-1 contradictions at the commits that caused them
pnpm bench perf [--tier merge|nightly]   # paired A/B against the stacked head and anchor fa44b9b
pnpm bench calibrate [--write]           # agreement of the last merge run with the 15 regrade reports
pnpm bench exemplars [--id openai-node]  # the gold control: the same criteria on pinned published SDKs
```

Journeys (`journeys/defs.ts`) are what a stranger does, step by step through the CLI, each step with
the exit and output the user was told to expect: J01 first kit, J02 regenerate is a no-op, J03 the
release loop (v1 kit, v2 spec, `bump --write`, `generate`, `verify`, release dry run), J04 a breaking
change is named and versioned, J05 the printed fix works. The stage tier runs J01 and J05, merge all
five. A step that needs a prerequisite outside Lockstep (Python `build` for the release proof) makes
the journey unknown, never red.

Facts (`facts/`) read one property from every surface and are false when two readings differ:
`credential.env`, `base-url.env`, `user-agent`, `package.version`, `release.bump`, `operation.set`,
`kit.compiles`. They run on the tier's fact kits.

Replay (`train/`) builds an old commit with `git archive` into `<cache>/builds/<sha>` (linking this
worktree's `node_modules`, never installing) and runs one check through that build. Perf (`perf/`,
`data/budgets.json`) runs the same command on head, base and anchor in rotating order each round and
reports the median per-round ratio with a 95% interval; merge and nightly tiers only, results in
`<cache>/last-perf.json`. Calibration (`calibrate/`) compares a run with the regrade cells in
`data/calibration/2026-11-17/`; every disagreement and every row a gold exemplar does not pass has a
written ruling in `data/calibration/settlements.json`. Exemplar hosts run behind a dead proxy for any
non-local host (`NO_EGRESS`), so an SDK that ignores the base URL fails locally instead of calling
the real API.

How a grade is made. Each rubric row (`data/rubrics/<area>.json`) has at most one criterion
(`criteria/<area>/`). A criterion runs on every subject of its area: the tier's kit set from
`data/tiers.json` for surface areas, the Lockstep tree and build for system areas. A row's status is
the worst over its subjects (fail, unknown, partial, pass). Score = (pass + 0.5 x partial) /
(rows - not-applicable). A = score at least 0.85 and at least ceil(0.9 x applicable) buyer-first
rows passing, on real subjects; B, C, D at the bands in `data/policy.json`. A row with no
criterion is unknown and counts against the area. A run over house fixtures and traps only is
ungraded.

The ledger (`ledger/ledger.jsonl`) is append-only: each line carries the sha256 of the line before.
Only merge and nightly runs with `--record` write run entries. The ratchet refuses a recorded run in
which a row went from pass to anything else, or from partial to fail or unknown, unless an `accept`
entry names that row, the move, the reason and a person.

The guard: a diff may change the product (`src`, `examples`, `scripts`, `action`) or the stick that
measures it (criteria, rubrics, labels, traps, corpus locks, policy, tiers, budgets, kernel debt, the
policy and scorecard code), not both. Wire labels are frozen; surface labels change only through the
relabel procedure. See `core/guard.ts` for rules G1 to G8.

Writing criteria: `AUTHORING.md`.
