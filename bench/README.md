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
```

How a grade is made. Each rubric row (`data/rubrics/<area>.json`) has at most one criterion
(`criteria/<area>/`). A criterion runs on every subject of its area: the tier's kit set from
`data/tiers.json` for surface areas, the Lockstep tree and build for system areas. A row's status is
the worst over its subjects (fail, unknown, partial, pass). Score = (pass + 0.5 x partial) /
(rows - not-applicable). A = score at least 0.85 and at least ceil(0.9 x applicable) buyer-first
rows passing, on real subjects; B, C, D at 0.65, 0.40, 0.20 (`data/policy.json`). A row with no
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
