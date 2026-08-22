# PayKit Playground

API client conformance audit. 2026-08-20. Mode: live.

## What we tested

- API: PayKit Playground 1.0.0. 5 operations, 5 resources, auth none
- Scenarios: 5
- Surfaces: http, Published TypeScript (@solana/pay-kit), Published Python (solana-pay-kit)
- Time to first finding: 952ms (machine time after the run started)

## What we found

- 10 client/API mismatches
- 0 critical, 8 high, 2 medium, 0 low, 0 informational
- No published SDK in the adapt registry matches this spec

## Highest severity

high · Published TypeScript (@solana/pay-kit) disagrees on list fortune

## Evidence

| Surface | Request | Status | Result |
| --- | --- | --- | --- |
| HTTP | GET /api/v1/fortune | 200 | ok |
| Published TypeScript (@solana/pay-kit) | GET /api/v1/fortune | not observed | fail |

Cause: published client did not execute: no adapter for fortune_list_1 (fortune.list)

Confidence: high (wire). Predicted spec diffs are not this table.

Impact: Breaks integrations or creates support tickets.

Detail: findings/f01.md

## What this is not

This is not a claim that Lockstep prevents all SDK drift.
We compare live HTTP to the clients we executed.
A predicted spec diff is not an observed runtime failure.
We do not discover undocumented paths, and we do not type-check.

## Recommended plan

P0. Fix critical and high findings. Rerun the suite.
P1. Keep the leftover `ci/lockstep.yml` in the client repo.
P2. Add scenarios for the next release, not more languages.
