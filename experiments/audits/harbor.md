# Harbor

Lockstep reference environment. Not a customer. Date: 2026-08-20. Mode: live.

## Executive

Your API: 12 operations, 4 resources, bearer auth, 2 published clients.

We tested: 13 scenarios.

Found: 4 client/API mismatches on Published Python 0.1.0. Published TypeScript agreed with HTTP. Generated TypeScript and Python agreed with HTTP.

Highest severity: Python `getCustomer` returns `email: null` for a required string.

After replacing `clients/python/sdk.py` with `clients/python-fixed/sdk.py`: 0 findings. 12/12 green.

## Findings

| Id | Severity | Step | Cause | Buyer? |
| --- | --- | --- | --- | --- |
| F01 | critical | get seeded customer | email: expected string, observed null | Yes. Data corruption. |
| F02 | high | get first seeded order | status renamed to state | Yes. Integrations break. |
| F03 | high | list page 2 | cursor dropped, first page returned | Yes. Silent wrong page. |
| F04 | critical | create shipment | POST /v1/shipment 404 | Yes. Cannot ship. |

Reproduction: `node dist/src/cli.js demo-harbor`

## Recommended plan

P0. Ship the four Python fixes. Keep the suite.
P1. Add `ci/lockstep.yml`.
P2. Do not add more languages until this matrix stays green.

Would a technical buyer care? Yes, if this were their production Python SDK. Harbor is the proof of method, not a logo.
