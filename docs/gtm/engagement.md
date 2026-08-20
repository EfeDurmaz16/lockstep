# Customer engagement

Goal: one real API, one published client, one sandbox, one audit.

Harbor is the reference. It is not this flow.

```text
Discovery call
     ↓
API + SDK access
     ↓
Sandbox credentials
     ↓
lockstep.yaml + adapters
     ↓
lockstep propose
     ↓
Human fills TODO_* and fences deletes
     ↓
Live HTTP
     ↓
Published client
     ↓
Conformance
     ↓
Findings
     ↓
Customer review
     ↓
Final audit folder
     ↓
Regression suite (they opt in)
```

The customer does not rewrite the API, regenerate SDKs, adopt MCP, or install a hosted product.

## Discovery

30 minutes. Technical buyer.

Ask:

- OpenAPI URL or file
- Published clients and versions
- Sandbox or test workspace
- One resource they would be embarrassed to have wrong

Do not pitch $22k. Do not pitch MCP.

Offer: short technical audit, one sample finding, or a paid/discounted first audit. List price stays $5k.

## Access

They mint a sandbox token. We set `LOCKSTEP_TOKEN` locally. We never commit it, log it, or put it in the report.

If they cannot give a sandbox, stop. Public docs are not a customer.

## Setup

```text
lockstep init --out lockstep.yaml
lockstep propose openapi.yaml --out scenarios/proposed.yaml
```

Fill adapters under `examples/customer/adapters/` as a pattern. Official SDKs need a thin wrapper. Do not generate a replacement and compare that.

`includeGenerated` stays false unless they ask to compare Lockstep-generated twins.

## Run

```text
LOCKSTEP_TOKEN=... node dist/src/cli.js audit --config lockstep.yaml --base-url https://sandbox.example.com --out lockstep-audit
```

HTTP is the oracle. The question is: does what they ship agree with what the API does?

## Human in the loop

| Machine | Human |
| --- | --- |
| Find a discrepancy | Decide if it matters |
| Reproduce it | Approve severity |
| Write the regression test | Decide whether it goes in CI |

This is part of the $5k, not a defect.

## Review

Ask, do not infer:

- Is this useful?
- Which findings matter?
- Which are noise?
- Is the report understandable?
- Do you trust the evidence?
- Would you put the suite in CI?
- Would you pay to keep it green?
- What did you expect that you did not get?

Write answers in `experiments/sales/metrics.md`.

## After one customer

Fix the methodology. Do not scale outreach. Do not add languages. Do not add MCP.

After three customers: productize only what we did three times.

## Permission

Do not publish the company name, findings, screenshots, or metrics without a written yes.
