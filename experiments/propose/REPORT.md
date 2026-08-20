# Scenario proposal

Hypothesis: a large API needs coverage-atom selection, not rank-then-slice and not fixed quotas.

## Method

Parse Polar 2026-10 (186 operations, 27 resources). Propose 20, 50, and 100 scenarios. No Polar HTTP call. No token.

## Polar 2026-10

| Limit | Resources | Operations | Mix | Runnable |
| ---: | ---: | ---: | --- | ---: |
| 20 | 18/27 | 51/186 | auth 1, lifecycle 17, pagination 1, list 1 | 3 |
| 50 | 27/27 | 82/186 | + lists, retrieve, filter, one delete | 28 |
| 100 | 27/27 | 98/186 | + more pagination, filters, deletes | 57 |

The first Polar run (rank + slice) was 20 lists. Quotas mixed kinds but still picked the first resources in IR order. Greedy coverage plus an auth/pagination bonus is what 20 looks like now.

Page-style lists emit `page: 1` and `page: 2`. They do not invent `next_cursor`.

## Decision

Keep the coverage selector. Quotas are gone. Limit 20 is a first look, not a full suite.
