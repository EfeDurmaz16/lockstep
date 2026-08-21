# DX score baseline

Generated 2026-08-21 by dx-score-0.1. Same checkers for kits and exemplars.

MD (Lockstep kits, standard plus house, auto): **53** over 5 specs (harbor, widget, polar-slice, pokeapi-slice, sse).
ME (exemplar packages, standard, auto): **81.4** over 5 of 5 vendors.

## Kits

| Spec | Score | Fail |
| --- | ---: | --- |
| harbor | 54.3 | TS-02 TS-03 TS-04 TS-05 TS-06 TS-10 TS-14 PY-02 PY-04 PY-08 CLI-05 MCP-06 MCP-08 DOC-05 DOC-08 PKG-01 PKG-02 PKG-03 PKG-04 PKG-05 PKG-08 |
| widget | 54.3 | TS-02 TS-03 TS-04 TS-05 TS-06 TS-10 TS-14 PY-02 PY-04 PY-08 CLI-05 MCP-06 MCP-08 DOC-05 DOC-08 PKG-01 PKG-02 PKG-03 PKG-04 PKG-05 PKG-08 |
| polar-slice | 54.3 | TS-02 TS-03 TS-04 TS-05 TS-06 TS-10 TS-14 PY-02 PY-04 PY-08 CLI-05 MCP-06 MCP-08 DOC-05 DOC-08 PKG-01 PKG-02 PKG-03 PKG-04 PKG-05 PKG-08 |
| pokeapi-slice | 53.3 | TS-02 TS-03 TS-04 TS-06 TS-10 TS-14 PY-02 PY-04 PY-08 CLI-05 MCP-02 MCP-06 MCP-08 DOC-05 DOC-08 PKG-01 PKG-02 PKG-03 PKG-04 PKG-05 PKG-08 |
| sse | 48.9 | TS-02 TS-03 TS-04 TS-06 TS-07 TS-10 TS-14 PY-02 PY-03 PY-04 PY-05 PY-08 CLI-05 MCP-02 MCP-06 MCP-08 DOC-05 DOC-08 PKG-01 PKG-02 PKG-03 PKG-04 PKG-05 PKG-08 |

## Exemplars

| Vendor | Score | Fail |
| --- | ---: | --- |
| stripe 22.5.0 | 87 | TS-03 PKG-03 PKG-08 |
| polar 0.49.0 | 78.3 | TS-01 TS-05 TS-10 DOC-05 PKG-04 |
| cloudflare 7.1.0 | 87 | TS-01 DOC-05 PKG-04 |
| square 45.1.0 | 82.6 | TS-01 TS-05 PKG-07 PKG-08 |
| adyen 32.0.0 | 72.2 | TS-02 TS-10 PKG-01 PKG-03 PKG-08 |

## Work order (K4 to K8)

Rules Lockstep fails on Harbor, in surface order. This is the close list, not a suggestion to change the rubric.

- TS-02
- TS-03
- TS-04
- TS-05
- TS-06
- TS-10
- TS-14
- PY-02
- PY-04
- PY-08
- CLI-05
- MCP-06
- MCP-08
- DOC-05
- DOC-08
- PKG-01
- PKG-02
- PKG-03
- PKG-04
- PKG-05
- PKG-08


## Gap by rule

| Rule | Harbor | Stripe | Polar | Cloudflare | Square | Adyen |
| --- | --- | --- | --- | --- | --- | --- |
| TS-01 | pass | pass | fail | fail | fail | pass |
| TS-02 | fail | pass | pass | pass | pass | fail |
| TS-03 | fail | fail | pass | pass | pass | na |
| TS-04 | fail | pass | pass | pass | pass | na |
| TS-05 | fail | pass | fail | pass | fail | pass |
| TS-06 | fail | pass | pass | pass | pass | pass |
| TS-07 | pass | pass | na | pass | pass | na |
| TS-08 | pass | pass | pass | pass | pass | pass |
| TS-09 | na | na | na | na | na | na |
| TS-10 | fail | pass | fail | pass | pass | fail |
| TS-11 | na | pass | pass | pass | pass | na |
| TS-12 | na | na | pass | na | pass | na |
| TS-13 | pass | pass | pass | pass | pass | pass |
| TS-14 | fail | pass | pass | pass | pass | pass |
| PY-01 | pass | na | na | na | na | na |
| PY-02 | fail | na | na | na | na | na |
| PY-03 | pass | na | na | na | na | na |
| PY-04 | fail | na | na | na | na | na |
| PY-05 | na | na | na | na | na | na |
| PY-06 | pass | na | na | na | na | na |
| PY-07 | pass | na | na | na | na | na |
| PY-08 | fail | na | na | na | na | na |
| CLI-01 | pass | na | na | na | na | na |
| CLI-02 | pass | na | na | na | na | na |
| CLI-03 | pass | na | na | na | na | na |
| CLI-04 | pass | na | na | na | na | na |
| CLI-05 | fail | na | na | na | na | na |
| CLI-06 | human | na | na | na | na | na |
| CLI-07 | pass | na | na | na | na | na |
| CLI-08 | pass | na | na | na | na | na |
| MCP-01 | pass | na | na | na | na | na |
| MCP-02 | pass | na | na | na | na | na |
| MCP-03 | pass | na | na | na | na | na |
| MCP-04 | pass | na | na | na | na | na |
| MCP-05 | pass | na | na | na | na | na |
| MCP-06 | fail | na | na | na | na | na |
| MCP-07 | pass | na | na | na | na | na |
| MCP-08 | fail | na | na | na | na | na |
| DOC-01 | pass | pass | pass | pass | pass | pass |
| DOC-02 | pass | pass | pass | pass | pass | pass |
| DOC-03 | pass | pass | pass | pass | pass | pass |
| DOC-04 | human | human | human | human | human | human |
| DOC-05 | fail | pass | fail | fail | na | na |
| DOC-06 | human | human | human | human | human | human |
| DOC-07 | na | na | na | na | na | na |
| DOC-08 | fail | na | na | na | na | na |
| PKG-01 | fail | pass | pass | pass | pass | fail |
| PKG-02 | fail | pass | pass | pass | pass | pass |
| PKG-03 | fail | fail | pass | pass | pass | fail |
| PKG-04 | fail | pass | fail | fail | pass | pass |
| PKG-05 | fail | na | na | na | na | na |
| PKG-06 | pass | pass | pass | pass | pass | pass |
| PKG-07 | pass | pass | pass | pass | fail | pass |
| PKG-08 | fail | fail | pass | pass | fail | fail |

## Notes

Human rules CLI-06, DOC-04, DOC-06 are listed as human and are not in the totals.
House rules MCP-04 and DOC-08 count in MD only.
A TypeScript-only package is not failed for missing CLI, MCP, or Python.
A migrate-only package bin is not a product CLI.
DOC-02 allows named placeholders such as YOUR_API_KEY. It fails YOUR_VALUE_HERE and JSON "string" sentinels.
DOC-07 is N/A when the page does not claim example output.
TS-03 and TS-04 are N/A when the client has no retry implementation.
This file does not retune a rule because Lockstep failed it.
Exemplar packages: stripe@22.5.0, @polar-sh/sdk@0.49.0, cloudflare@7.1.0, square@45.1.0, @adyen/api-library@32.0.0.

