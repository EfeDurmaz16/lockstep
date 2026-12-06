# Labeled truth

This folder holds the hand-checked truth that `pnpm bench truth` scores Lockstep's tools against. Every
file is pinned by sha256 in `labels.lock.json`; `bench truth` refuses to score when a file does not match
its lock. The labels name companies and their SDKs: they stay inside `bench/data` and never go into
`src`, a kit, a report or a published package.

## Two levels

| Level | Folder | What it holds | Can it change? |
| --- | --- | --- | --- |
| wire | `wire/` | what went over the wire or is in a spec: planted changes and lies, findings checked against SDK source, registries and live outputs | No. Frozen. A new case gets a new id; an existing case is never edited or removed. |
| surface | `surface/` | what depends on emitted code: compile breaks of a fixed caller against a generated SDK, printed names, CLI flags | Only through the relabel procedure below, with a `relabel` ledger entry. |

The guard enforces both (`bench/core/guard.ts` rules G6 and G7) once PR 1 has merged.

## The three classes

Every judged finding carries one class. Precision in `src/data/precision.json` is computed on `defect` only.

| Class | Meaning |
| --- | --- |
| `defect` | The claim as stated holds, and the owner should act on it. |
| `true-not-defect` | The claim as stated holds, but it is not a defect the owner cares about: an intentional omission, a benign behavior, a legacy alias, or a severity or framing that misleads. |
| `false` | The claim as stated does not hold, in whole or in part. |

A shown finding that no label matches is `unjudged`. It is counted and reported, and never as correct.

How each data set maps its source rulings to the three classes:

| Data set | Source ruling | Class |
| --- | --- | --- |
| `wire/change-impact/singles`, `real-pairs` | a row at a severity above the change's bucket (breaking on a warn or safe change, warning on a safe change) | `false` |
| | any other row on a `break` or `sdk-break` change (an under-called break stays a defect; the severity miss is counted apart as `severityRight`) | `defect` |
| | any other row on a `warn` or `safe` change | `true-not-defect` |
| `wire/published-audit/findings` | the regrade's hand triage by root cause: real drift (audiences sent to segments, topics.list takes no limit, Python KeyError on an optional field) | `defect` |
| | real wire behavior, benign or rated far too high (GET sends `{}`, path id repeated in the body, SDK adds `http_headers`) | `true-not-defect` |
| | not an SDK fault (the adapter cannot walk pages, camelCase response mapping read as data loss, unfilled scenario captures) | `false` |
| `wire/published-audit/adapt-ops` | a missing claim on a route the SDK sends | `false` |
| | a missing claim on `/audiences` (the SDK sends `/segments`) | `defect` |
| | a missing claim on a route no method sends (legacy aliases, real gaps) | `true-not-defect` |
| | a mapping to the labeled method (a fact row, kept out of precision.json) | `true-not-defect` |
| | a mapping to any other method | `false` |
| `wire/fleet/findings` | T (holds, a buyer should act) | `defect` |
| | T-weak (holds, not a defect, or the framing misleads) | `true-not-defect` |
| | Partial (some items hold) and F (wrong) | `false` |
| `wire/check-engine/false-reds` | a red caused by a body or parameter check built itself, or by the reference server | `false` |
| | the model lost request fields (POST /data_attributes) | `defect` |
| `wire/drift-matrix/plants` | every finding of the reviewed hand-written-SDK audit is a planted drift | `defect` |

Verdict sets (mutants, plants, compile breaks, release states, known drift) have no finding list in
the evidence: each case records whether the tool caught the planted or known item at `9338690`, and
the score is recall only.

## Files

| File | Tool | Cases | Read by |
| --- | --- | --- | --- |
| `wire/change-impact/singles.json` (+ `specs/`, `recorded/`) | diff, oasdiff | 40 single-change Acme pairs | CH-01, CH-02, CH-03, CH-08 |
| `wire/change-impact/real-pairs.json` | diff | the combined Acme pair, 23 rows | CH-05, CH-06, CH-13 |
| `wire/change-impact/observe.json` | diff --observe | Acme counts | CH-12 |
| `surface/change-impact/compile-breaks.json` | bump | 40 cases, errors per language | CH-03 |
| `surface/change-impact/cli-flags.json` | diff, pr-check | 7 CLI flag changes (T05 to T11) | G8-09 |
| `surface/custom-code/plan.json` | generate, verify | 20 scripted spec edits, 1 planted overlap | G8-12 |
| `wire/train/fleets.json` | sync | 3 fleets of 4 targets, 20 changes, 240 cells | G8-16 |
| `wire/check-engine/mutants.json` | check | 20 kit mutants, 3 model mutants | CE-02 |
| `wire/check-engine/false-reds.json` (+ `recorded/`) | check | 12 failed rows on 3 specs | CE-01 |
| `wire/published-audit/adapt-ops.json` (+ `recorded/`) | adapt | 1,142 operations, 3 npm SDKs | PA-04, PA-06 |
| `wire/published-audit/findings.json` (+ `recorded/`) | audit | 100 findings, 3 runs | PA-02, PA-03, CS-03 |
| `wire/fleet/findings.json` (+ `recorded/`) | fleet | 80 judged findings, 24 not-judged lines, 7 fleets | FR-02, FR-04, FR-05, FR-13 |
| `wire/fleet/jotform-matrix.json` | fleet | coverage per SDK, 5 deprecations | FR-06, FR-07 |
| `wire/fleet/release-state.json` | fleet | 11 SDKs | FR-08 |
| `wire/fleet/known-drift.json` | fleet | 76 items with source links | FR-12 |
| `wire/drift-matrix/plants.json` (+ `recorded/`) | several | 46 plants, 3 controls, 12 blame labels | DM-01 to DM-12, DM-14 |
| `wire/org/README.md` | org | the kind and provenance definitions the org labels use (design-pr2.md 4.3) | the labeling procedure |
| `wire/org/inventory.json` | org | 110 orgs, 485 sources: kind, language, provenance, family, package, generator | G2-01, G2-02, G2-03 |
| `wire/org/registry.json` | org | 300 packages, truth from each registry's own endpoint | G2-04 |
| `wire/org/jotform-probe.json` | org | 2 Jotform routes the live API answers as deprecated | G2-08 |
| `wire/org/facts.json` | org | 200 shown facts sampled by kind and stratum (seed in the file), each ruled true or false against its own links with the link that settles it; 20 marked for the founder's check | G2-05, G2-06 |
| `wire/agent/safety-adyen.json` | agent surfaces (PR 7) | the safety class (read, write, destructive, money) of all 28 Adyen Checkout operations, with a reason each | G7-02, G7-03 |
| `wire/agent/safety-hetzner.json` | agent surfaces (PR 7) | the safety class of all 190 Hetzner Cloud operations | G7-02 |
| `wire/agent/safety-github-sample.json` | agent surfaces (PR 7) | the safety class of 150 GitHub operations drawn by method with `stratifiedSample` (seed in the file) | G7-02 |
| `wire/agent/injection-1000.json` (+ `injection-gen.mjs`) | agent surfaces (PR 7) | 1,000 field values mixing text with C0, C1, CSI, OSC 8, OSC 52, DCS, APC, PM, bidi, zero-width and tag characters, each with the code points that must not reach a terminal; the generator rewrites the file byte for byte from the stored seed | G7-19, R1 |
| `surface/mcp/tool-text-github.json` | agent surfaces (PR 7) | 100 GitHub operations drawn by method (seed in the file): the producer of each path input, or none, and the object and verb a tool description must name | G7-18 |
| `surface/cli/aliases.json` | agent surfaces (PR 7) | the CLI command words and MCP tool name of every operation of the four gate kits generated at base `8418ff6d`: the old spellings that must still dispatch | G7-21 |

Every file starts with the same envelope: `schema` (`bench.labels/v1`), `id`, `level`, `tool`,
`source` (the evidence it came from and the import script), `provenance`, `labeledBy`, `labeledAt`,
and for surface files `relabel: "surface-v1"`. The body is the shape the bench criteria read;
`bench/truth/datasets.ts` turns each body into the normalized `LabelFile` it scores.

The PR 7 agent files (`wire/agent/`, `surface/mcp/tool-text-github.json`, `surface/cli/aliases.json`) use
their own envelope: `schema` (`bench.labels.agent-safety/v1`, `bench.labels.injection/v1`,
`bench.labels.tool-text/v1`, `bench.labels.aliases/v1`), `spec` and `specSha256` (the gate pin), `labeler`,
`date`, `method` (the class rules or the procedure, in full) and `seed` where a sample or a generator is
involved. They were labeled on 2026-12-05 by an agent (Claude Opus) from each API's own spec text; no
label was set from the product's safety or naming code. The alias list was read from kits generated at
base `8418ff6d`, and the injection strings come from the seeded generator, not from a spec.
**A founder spot-check of these files is pending.** `bench/test/labels-pr7.test.ts` checks their shapes,
the operation counts against the pinned specs, the seeded draws and the injection generator's output.

`recorded/` holds the tool outputs the regrade measured at `9338690`, trimmed to the fields the
kernel's legacy adapters read (no machine paths). `bench truth` scores them by default; `--live` runs
the build under test instead wherever the input is on disk (the Acme change pairs today).

## Where the truth came from

All of it comes from `experiments/research/2026-11-17/regrade-evidence/` and the reports in
`experiments/research/2026-11-17/regrade/`, plus the corpus reports in `.../campaign2/corpus-*.md`. The
scripts under `bench/truth/import/` did the one-time conversion; each label file names its script in
`source`. Rerunning a script is how a relabel re-derives a surface file. Running one on a wire file is
only for adding new cases: the existing ones are frozen.

## Relabel procedure `surface-v1`

This is the only way a surface file changes. It exists for PRs that change emitted code on purpose
(PR 6 and PR 7), so that names and compile breaks that move with the emitter do not stay stale.

1. Build the head: `pnpm build && pnpm build:bench`.
2. For each surface file to relabel, regenerate the kits it names with the head build (for
   `surface/change-impact/compile-breaks.json`: the 40 Acme single-change kits, `lockstep generate`
   from `wire/change-impact/specs/`).
3. Re-derive the file by the method in its `source` field (for compile breaks: build the same fixed v1
   callers with `tsc --strict`, pyright standard and `go build -gcflags=-e`, count errors per case and
   language). Never edit a count by hand.
4. Write the new file, run `pnpm bench truth --lock`, and record the old and new sha256.
5. Append the ledger entry:
   `{"kind": "relabel", "files": [{"path": ..., "before": ..., "after": ...}], "procedure": "surface-v1", "by": ...}`.
   A human or a second agent signs `by`; the agent that changed the emitter never does.
6. Commit the surface file, the lock and the ledger line in one commit that touches nothing else.

## Adding a case

Add it with a new id, run `pnpm bench truth --lock`, and commit the label file and the lock together
in a commit that touches no product file. `pnpm bench truth --verify` checks the files against the lock.
