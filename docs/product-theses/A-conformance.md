# A. API surface conformance

## Claim

Published and generated clients should agree with live HTTP on the same scenario.

## Problem

SDKs compile and still lie. Harbor Python sets `email` to null, renames `status`, drops `cursor`, posts a stale path.

## Buyer

API / SDK / DX engineer at a company that already ships at least one official client.

## Urgency

High when a support ticket names a field. Low as a standing budget line.

## Alternatives

Schemathesis, Portman, Dredd: HTTP vs spec. Speakeasy contract tests: generated SDK vs mock, success-only, Enterprise add-on. None execute an arbitrary published package as the question.

## Score

Evidence 5. Harbor 4 findings → 0. Widget lie. Drift 8/10. Wild 14% yes / 54% no.

Buyer 4. Real title. No paid yes yet.

Fit 5. This is what the harness already does.

Moat 3. Anyone can write an integration test. The matrix plus traces plus leftover suite is the product.

Pay 3. The price is a hypothesis. First audit may be cheaper to get a sandbox.

## Failure

OpenAPI is the input, so undocumented live paths never run. Streaming, webhooks, types-only lies, and languages we do not execute are misses. We say so.

## Wedge

The audit. One sandbox.
