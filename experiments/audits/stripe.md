# Stripe API

Date: 2026-08-20. Spec: stripe/openapi `latest/openapi.spec3.json` (4,482,264 bytes)
Mode: static. No live key. Do not claim we caught stripe-go.

## Inventory

| Item | Value |
| --- | --- |
| Operations | 621 |
| Schemas | 1596 |
| Resources in IR | 2 (tag grouping is weak) |
| Auth | basic (from security schemes) |

## Lockstep run

Run 1 generate FAIL: `Invalid string length` while serializing the IR.
Run 2: generate PASS after omitting huge `ir.json`. TypeScript PASS. Python PASS.

HTTP not run. No secret key used.

## Failures

The IR still collapses 621 operations into 2 resources. MCP (cap 15) would be useless on this grouping.

## Recommended next step

Do not sell a Stripe replacement. Use Stripe as a stress test. A $42k kit that emits two resource buckets is not shippable.
