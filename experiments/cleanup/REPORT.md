# Cleanup campaign report

Date: 2026-08-24

## Result

KNOWN moved from 22 open Lockstep defects to one chosen survivor. Seven defects were discovered after C1. In total, 28 of 29 tracked Lockstep defects are closed. Three external rows remain excluded from KNOWN.

The survivor is GEN-09. Collection GETs without a verb leaf remain kind `list`, including stream-like operations. Changing operation kind from content type would add a naming rule costed at one week. It is an annoyance, not a conformance break. Generated stream helpers use the independent `op.stream` signal. The decision is in `docs/limitations.md`.

## Cost by class

No reliable engineering-hours clock was kept, so this report does not invent one. Defect rows and measured corpus effects are the available cost record.

| Class | Tracked | Closed | Survived | Measured effect |
| --- | ---: | ---: | ---: | --- |
| generator | 11 | 10 | 1 | Six corpus rows moved from fail to pass. Three SSE DX rules moved to pass. |
| harness | 15 | 15 | 0 | Seven blocked corpus verdicts became passes. Five later harness defects were found and closed during reruns. |
| docs | 3 | 3 | 0 | Consumer install leads, linked docs ship, and auth-free kits omit fake token setup. |
| not ours | 3 | 0 | 3 external | Excluded from KNOWN. The pnpm 11 environment issue is documented. |

GEN-01 and GEN-02 are one path-encoding cause but remain two corpus rows. GEN-04 and GEN-05 share one unresolved-Python-reference cause. The table keeps measured rows separate from implementation causes.

## Metric reconciliation

| Metric | Before | After |
| --- | ---: | ---: |
| KNOWN | 22 | 1 reasoned survivor |
| M3CFULL | 38/51 | 51/51 |
| MD | 98.8 | 100 |
| MN held-out | 125/2451 | 125/2451 |
| MU2 mapped | 47/48 vs 47/48 | 47/48 vs 47/48 |
| MSTAB with lockfile | 100% | 100% |
| MI incidents | 60/60 | 60/60 |
| MI rules | 10/10 | 10/10 |
| DET | pass | pass |
| Cold start | blocked by init and docs friction | 8.36 seconds, zero interventions, pass |

M3CFULL attribution stays separate:

- Harness repairs: 38/51 to 45/51.
- Generator repairs: 45/51 to 51/51.
- C6 regressions: fixed before the final five-shard 51/51 run, with no product-credit rows added.

The four claims also pass on Harbor and the frozen local slices. The cold start used a tarball, a parent Grain spec, and no token. Generated TypeScript imported successfully.

## Decisions

- C4: support generated SSE iteration. TypeScript exposes `AsyncIterable`; Python exposes sync and async iterators plus context managers. The parser remains bounded and does not claim live third-party streaming.
- C5: decline GEN-09. One week of naming work is poor value for an annoyance that does not block streaming or conformance.
- C5: do not work around pnpm's invalid `devEngines.packageManager.version` range. Document it as an external environment issue.
- C6: DOC-01 measures install plus the real auth contract. An auth-free API passes by saying no authentication is declared, not by inventing a token variable.

## Verification

- `pnpm check`: green, 489 tests.
- M3CFULL: fresh final shards 7/7, 13/13, 13/13, 13/13, and 5/5.
- MD 100, ME 82.2.
- MI incidents 60/60 and rules 10/10.
- Harbor lockfile stability and deterministic-byte tests pass.
- Grain cold install: 8.36 seconds, zero interventions.
