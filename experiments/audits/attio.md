# Attio REST API

Date: 2026-08-20. Spec: https://api.attio.com/openapi/api
Mode: static. No sandbox. No published REST SDK to execute.

## Inventory

| Item | Value |
| --- | --- |
| OpenAPI | 3.1.0, version 2.0.0 |
| Operations | 79 |
| Resources | from IR |
| Auth | from parse |
| Official REST SDK | none found |
| Official CLI | App SDK CLI only |
| Official MCP | yes, mcp.attio.com |

## Lockstep run (run 2, sanitized IDs)

| Stage | Result |
| --- | --- |
| Parse | PASS |
| Generate | PASS |
| TypeScript compile | PASS |
| Python compile | PASS |
| HTTP execute | not run (needs credentials) |
| Conformance | not run |

## Failures

Run 1 failed TypeScript and Python compile because operation IDs needed sanitizing. Run 2 compiled both.

No live sandbox was exercised. No invented field bugs.

## Recommended next step

Wedge is plausible: they publish OpenAPI and an MCP, not a REST SDK. Do not sell until one sandbox list/get is green. Audit ($5k) is the honest first offer.
