# Cleanup campaign report

Date: 2026-08-24

## Result

KNOWN moved from 29 open Lockstep defects to one chosen survivor. Twelve defects were discovered after C1. In total, 40 of 41 tracked Lockstep defects are closed. Three external rows remain excluded from KNOWN.

The first C1 inventory was incomplete. A delayed source audit recovered seven pre-C1 small and mid-band rows. Five still failed on the pushed `v0.2.0` tree. Their repairs exposed one more pagination defect. Adversarial review found four follow-up regressions before the final rerun. This report includes the corrected inventory and measurements.

The survivor is GEN-09. Collection GETs without a verb leaf remain kind `list`, including stream-like operations. Changing operation kind from content type would add a naming rule costed at one week. It is an annoyance, not a conformance break. Generated stream helpers use the independent `op.stream` signal. The decision is in `docs/limitations.md`.

## Cost by class

No reliable engineering-hours clock was kept, so this report does not invent one. Defect rows and measured corpus effects are the available cost record.

| Class | Tracked | Closed | Survived | Measured effect |
| --- | ---: | ---: | ---: | --- |
| generator | 13 | 12 | 1 | Six large-band rows moved to pass. NOAA auth and Attio nested-cursor helpers also closed. Three SSE DX rules moved to pass. |
| harness | 25 | 25 | 0 | Seven large-band verdicts and four reproduced small or mid-band verdicts moved to pass. Two omitted rows were already green after shared repairs. Four follow-up regressions closed without corpus credit. |
| docs | 3 | 3 | 0 | Consumer install leads, linked docs ship, and auth-free kits omit fake token setup. |
| not ours | 3 | 0 | 3 external | Excluded from KNOWN. The pnpm 11 environment issue is documented. |

GEN-01 and GEN-02 are one path-encoding cause but remain two corpus rows. GEN-04 and GEN-05 share one unresolved-Python-reference cause. HAR-19 and HAR-20 share stable operation references. The table keeps measured rows separate from implementation causes.

## Metric reconciliation

| Metric | Before | After |
| --- | ---: | ---: |
| KNOWN | 29 | 1 reasoned survivor |
| M3C small | 22/24 | 24/24 |
| M3C mid | 18/23 | 23/23 |
| M3CFULL | 38/51 | 51/51 |
| MD, frozen old DOC-01 rule | 98.8 | 98.8 |
| MD, current DOC-01 rule | not comparable | 100 |
| MN held-out | 125/2451 | 125/2451 |
| MU2 mapped | 47/48 vs 47/48 | 47/48 vs 47/48 |
| MSTAB with lockfile | 100% | 100% |
| MI incidents | 60/60 | 60/60 |
| MI rules | 10/10 | 10/10 |
| DET | pass | pass |
| Cold start | blocked by init and docs friction | 11.233 seconds, zero interventions, pass |

M3CFULL attribution stays separate:

- Harness repairs: 38/51 to 45/51.
- Generator repairs: 45/51 to 51/51.
- C6 regressions: fixed before the final five-shard 51/51 run, with no product-credit rows added.
- Delayed C6 follow-up: small 22/24 to 24/24 and mid 18/23 to 23/23. These seven rows were omitted from C1, not newly created credit.
- Adversarial follow-up: canonical operation references, path-template identity, scalar expandable-id capture, and schema-valid terminal cursors closed before the final rerun.

The old-rule cell scores the final generated kits with DOC-01 frozen to its pre-C6 requirement for an environment variable. It attributes 1.2 points of the final score to the auth-contract rule correction. The aggregate hides real code gains that used unchanged rules: the PKG rows now pass, and SSE moved from 82 to 98 under the old rule because TS-07, PY-03, and PY-05 now pass. The remaining two SSE points come from no longer penalizing a correctly auth-free API.

The four claims also pass on Harbor and the frozen local slices. The cold start used a tarball, a parent Grain spec, and no token. Generated TypeScript imported successfully.

## Decisions

- C4: support generated SSE iteration. TypeScript exposes `AsyncIterable`; Python exposes sync and async iterators plus context managers. The parser remains bounded and does not claim live third-party streaming.
- C5: decline GEN-09. One week of naming work is poor value for an annoyance that does not block streaming or conformance.
- C5: do not work around pnpm's invalid `devEngines.packageManager.version` range. Document it as an external environment issue.
- C6: DOC-01 measures install plus the real auth contract. An auth-free API passes by saying no authentication is declared, not by inventing a token variable.
- C6 follow-up: ambiguous operation ids use `METHOD /path` in scenarios. Nested lifecycles bind the last child identity parameter, not the first parent parameter.

## Verification

- `pnpm check`: green, 513 passed and 3 skipped.
- M3C small: 24/24 in `experiments/cleanup/m3c-small.json`.
- M3C mid: 23/23 in `experiments/cleanup/m3c-mid.json`.
- M3CFULL: 51/51 in `experiments/cleanup/m3c-large-a.json` and `experiments/cleanup/m3c-large-b.json`.
- Corpus falsification: Widget turns red on a generated Python route defect, Harbor turns red on a harness-observed path mismatch, and Customer turns red on a live response-schema lie.
- MD 98.8 on the frozen old DOC-01 rule and 100 on the current rule. ME 82.2 after rescoring all five vendors with the current rule.
- MI incidents 60/60 and rules 10/10.
- Harbor lockfile stability and deterministic-byte tests pass.
- Grain cold install: 11.233 seconds, zero interventions.

## Release note

The pushed `v0.2.0` tag contains the first C6 close, not this delayed correction. Do not cite that tag as the release containing the recovered small and mid-band fixes.
