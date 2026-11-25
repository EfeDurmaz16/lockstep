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
pnpm bench ledger stick-change --base <ref> --why text --by name
pnpm bench guard --base <ref> [--pr N]
pnpm bench lab <command>    # lab instruments moved out of the lockstep CLI
pnpm bench journey [--id J03]   # the stranger journeys J01 to J05 through the CLI under test
pnpm bench replay           # the three campaign-1 contradictions at the commits that caused them
pnpm bench perf [--tier merge|nightly]   # paired A/B against the stacked head and anchor fa44b9b
pnpm bench calibrate [--write]           # agreement of the last merge run with the 15 regrade reports
pnpm bench run --tier merge --area cli --kit harbor --kit adyen-checkout --kit github --json > run.json
pnpm bench calibrate --run run.json      # calibration on the kits a regrade report graded (never recorded)
pnpm bench exemplars [--id openai-node]  # the gold control: the same criteria on pinned published SDKs
pnpm bench exemplars --write             # the same, and store the scores as the reference lines of grade
pnpm bench blind build [--row cold-start/CS-10]   # blind bundles for the judged rows (no model call)
pnpm bench blind ingest --result panel.json --key key.json --write   # panel answers to judged records
```

Blind (`blind/`): a judged row has no machine check, so a panel compares the Lockstep kit of an
exemplar's own API with that exemplar. `blind build` writes one bundle per row (sides a and b by a
coin toss, producer names scrubbed) and a key outside the bundles dir; `blind ingest` maps the
panel's answers back through the key, refuses an answer for another bundle (sha256), and writes
`data/judged/<area>/<ROW>.json` for the subject side. Bench never calls a model. `blind build` also
writes `<out>/manifest.json` (rows asked, bundles, skipped rows): a row whose side cannot be built is
skipped with its reason and the build still exits 0. `manifest.json` and `key.json` are not for the panel.

Journeys (`journeys/defs.ts`) are what a stranger does, step by step through the CLI, each step with
the exit and output the user was told to expect: J01 first kit, J02 regenerate is a no-op, J03 the
release loop (v1 kit, v2 spec, `bump --write`, `generate`, `verify`, release dry run), J04 a breaking
change is named and versioned, J05 the printed fix works. The stage tier runs J01 and J05, merge all
five. A step that needs a prerequisite outside Lockstep (Python `build` for the release proof) gets
it from `core/toolchain.ts` when uv is installed; without uv the journey is unknown, never red.

Facts (`facts/`) read one property from every surface and are false when two readings differ:
`credential.env`, `base-url.env`, `user-agent`, `package.version`, `release.bump`, `operation.set`,
`kit.compiles`. They run on the tier's fact kits; `kit.compiles` also runs on every surface tier kit,
the ones whose generate failed included. `operation.set`'s bar is bench's own reading of the spec.

Replay (`train/`) builds an old commit with `git archive` into `<cache>/builds/<sha>` (linking this
worktree's `node_modules`, never installing) and runs one check through that build. Perf (`perf/`,
`data/budgets.json`) runs the same command on head, base and anchor in rotating order each round and
reports the median per-round ratio with a 95% interval; merge and nightly tiers only, results in
`<cache>/last-perf.json`. Calibration (`calibrate/`) compares a run with the regrade cells in
`data/calibration/2026-11-17/`; every disagreement and every row a gold exemplar does not pass has a
written ruling in `data/calibration/settlements.json`; an exemplar ruling is bound to the bench note it
was written against and goes stale when the note changes.

The exemplar control (`calibrate/control.ts`; founder decision, 2026-11-23). The rubric asks more than
the best public SDKs deliver, and it stays that strict: A is still at least 85 percent of the applicable
rows and 9 of 10 buyer-first rows, and no exemplar reaches it. So the control does not ask an exemplar
to score A. It asks whether the instrument reads a real SDK correctly. `bench exemplars` exits 0 when,
for every exemplar it ran:

1. every row below pass (fail, partial or unknown) has a current ruling: none without a ruling, none
   stale, none `open`;
2. the rows ruled `instrument-gap` (bench could not read that SDK) are at most 10 percent of the
   exemplar's applicable rows (`INSTRUMENT_GAP_CEILING`; 51 applicable rows allow 5).

An exemplar that could not be loaded fails the control. The four rulings are `exemplar-fails` (the SDK
really breaks the rule; the ruling names the file and line), `instrument-gap`, `criterion-fixed` and
`row-dropped`. The exemplar's score is kept as a reference: `bench exemplars --write` stores it in
`data/exemplars/reference.json`, and a grade prints, for each surface area, "best public SDK scores X
on this rubric" next to the Lockstep grade (`references` in the run JSON and in the ledger run entry).
The line is a reading, not a bar; it says so when the control does not pass on that exemplar or when
the criteria changed since it was measured. Exemplar hosts run behind a dead proxy for any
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
Only merge and nightly runs with `--record` write run entries, and only from a clean tree with the
repo's own fresh build, a full plan (facts, journeys and perf included) and every subject resolved.
A run entry keeps the area rows, a cell per row and kit, criterion versions, the kit set, facts,
journeys, perf and truth scores. The ratchet refuses a run in which a row or a cell went from pass to
anything else (or partial to fail or unknown), a fact or journey went false, a perf budget failed or
its anchor ratio rose above the recorded one, or a live truth score fell below the recorded interval,
unless an `accept` entry names that key, the move, the reason and a person. A changed instrument,
kit set or criterion version needs its ledger entry too. Merge runs print the ratchet even when not
recording. Truth runs live where its input is on disk or pinned (`truth/tools/live.ts`): diff,
bump, adapt, audit, the check mutants, check on the false-red specs (the Whop spec only at nightly),
fleet on the pinned orgs (findings, known drift, release state; each source the local path of its
pinned commit, fetched once into `<cache>/sources` by `core/sources.ts`), the drift-matrix plants
that DM-01, DM-02 and DM-04 to DM-09 re-measure in the same run (`truth/tools/plants.ts` reads their
verdicts; a plant no criterion re-plants keeps the regrade's verdict and the score note says so) and the
reviewed hand-SDK audit, at merge. Recorded only: the oasdiff reference scores and the
published-against-generated plants, outputs of 9338690 which the ratchet does not hold (they cannot move).

The guard: a diff may change the product (`src`, `examples`, `scripts`, `action`) or the stick that
measures it (all of `bench` except `lab`, `test`, the ledger and prose, plus `src/data/precision.json`),
not both. Criteria are checked one by one; any other changed measuring file needs a `stick-change`
ledger entry with its before and after sha256; wire labels are frozen whatever key holds their items;
surface labels change only through the relabel procedure; a frozen policy changes alone, behind a new
`policy-freeze` entry, and `loadPolicy` refuses a policy.json the latest freeze does not name. See
`core/guard.ts` for rules G1 to G10. CI runs the guard on every pull request once the base has the bench.

Writing criteria: `AUTHORING.md`.
