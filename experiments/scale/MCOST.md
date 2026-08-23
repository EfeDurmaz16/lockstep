# MCOST (S5)

Stands in for: is generate-plus-check usable at this size.

Looks wrong if we timed a lab dump of `ir.json` rather than the customer folder, or the machine was also running other heavy jobs. S4 remasure shared the machine with five shard processes. Treat walls as order-of-magnitude.

Source: `s4.json` via `extract-mcost.mjs`. `check_ms` is wall minus parse minus generate.

## Table

| Spec | Ops | Generate ms | Check ms | Wall ms | Peak RSS MB | Claims |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| docker | 106 | 89 | 12013 | 12275 | 322 | pass |
| confluence | 130 | 246 | 13921 | 14248 | 341 | pass |
| harbor-cncf | 202 | 144 | 12620 | 12934 | 271 | pass |
| okta | 734 | 471 | 12458 | 13742 | 640 | pass |
| stripe | 621 | 8782 | 23253 | 35305 | 2123 | fail |
| kubernetes | 1190 | 1141 | 22731 | 24072 | 953 | pass |
| github | 1220 | 1352 | 21750 | 23430 | 1011 | fail |
| gitlab | 1752 | 1387 | 25678 | 28399 | 1167 | pass |
| posthog | 1945 | 3010 | 26263 | 32053 | 1640 | pass |
| cloudflare | 3334 | 8339 | 104968 | 115420 | 1871 | pass |

Highest peak RSS on the remasure: stripe 2123 MB. Longest wall: cloudflare 115 s.

## Limit

No spec exhausted memory or the 15 minute ceiling. The working statement: this tool is usable through at least 3334 operations on this machine. Generate plus a bounded four-claim check can take about two minutes and about 2 GB RSS at that size. There is no smaller cutoff to write.
