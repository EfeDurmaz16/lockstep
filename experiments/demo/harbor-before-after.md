# Harbor before / after

Lockstep reference environment. Not a customer.

| | Before | After |
| --- | --- | --- |
| Published TypeScript | PASS | PASS |
| Published Python | FAIL (4 findings) | PASS |
| Scenarios | 13 | 13 |

Before findings:

- critical get seeded customer: email: expected string, observed null
- critical create shipment: path: expected /v1/shipments, observed /v1/shipment
- high get first seeded order: status renamed to state
- high list page 2: query: missing cursor

Regenerate: `lockstep audit --demo`.
