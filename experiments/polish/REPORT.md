# Polish campaign

Law: `docs/polish-campaign-prompt.md`. The blind aesthetic panel stayed closed.

## What the input measurement showed

On the declared 98-spec corpus, MR was 74.1% operation descriptions, 78.2% parameter descriptions, and 6.6% schema examples. Vendor-authored specs were richer than community specs (85.4% vs 48.0% operation descriptions). MQ all-four was 0.0% before fullDocs because the emitter never wrote `@returns`.

Ceiling: output first. Specs often had descriptions; the generator dropped them.

## Which additions worked

| Change | MQ all-four (declared seven) | MD | Kept |
| --- | --- | --- | --- |
| fullDocs | 0.0% → 64.3% | 86.9 | yes, default on |
| conventionalOrder | 0.0% | 86.9 | no |
| blankLineRhythm | 0.0% | 86.9 | no |

## What the lockfile bought

Harbor MSTAB is 17/17 with `lockstep.lock` after a get→retrieve naming bump, and 16/17 without it. Same spec plus same lockfile produces identical `sdk.ts` and `lockstep.lock`.

Names come from the naming policy. The lockfile freezes them. A model does not rename.

## What polish bought

IR-only prose, no vendor text, no API key.

| Spec | W4 unanswered before | W4 after | MQ before | MQ after |
| --- | --- | --- | --- | --- |
| harbor | 4 | 0 | 62.5% | 62.5% |
| polar-slice | 4 | 1 | 76.2% | 76.2% |
| pokeapi-slice | 4 | 2 | 75.0% | 75.0% |

The W4 instrument moved (mean 4.0 → 1.0). MQ did not. fullDocs already set the MQ flags. Names stayed identical.

Keep polish. Vendor calibration on the frozen Stripe excerpt was 6 unanswered. That is an anchor, not a ship vote.

## What it cost

Nothing on the four claims, M3C, MD, MN, MI, MU2, DET, or M4.

| Metric | Value | Note |
| --- | --- | --- |
| Four claims | green | `pnpm check` 409 tests, including Harbor / polar-slice / pokeapi-slice |
| M3C | 22/24, 18/23, 7/10 | cited from the existing corpus; no new generation-lab run |
| MD | 86.9 | re-scored on the frozen DX set |
| MN handwritten | 107/549 (19.5%) | unchanged; polish does not rename |
| MI | 60/60 incidents, 10/10 rules | Harbor re-score |
| MU2 | 47/48 vs 47/48 | not re-run; names identical |
| DET | pass | lockfile tests |
| M4 | green | this check |
| Cold start | 6 min | existing M2 on PokeAPI |
| PKG-01..05, PKG-08 | fail | no `package.json` or `py.typed` yet |

## Knobs

`generate.fullDocs` default true. `generate.conventionalOrder` and `generate.blankLineRhythm` default false. `lockstep polish` writes lockfile prose. `lockstep generate` reads the lockfile and never runs a model.
