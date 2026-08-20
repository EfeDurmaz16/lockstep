# Wire path encoding

Date: 2026-08-20. Not added to the wild-drift 70.

## Hypothesis

Response-body compare misses a client that percent-encodes `/` in a path parameter when HTTP does not. Cloudflare python #2718 is that class.

## Method

`compare` now diffs recorded request URLs. Query order is ignored. Raw path encoding is not.

Fixture: HTTP `.../ai/run/@cf/meta/llama` vs client `.../ai/run/@cf%2Fmeta%2Fllama`. Same 200 body.

## Result

Mismatch cause: `path encoding: expected .../@cf/meta/llama, observed .../@cf%2Fmeta%2Fllama`. Severity high.

HTTP `fillPath` keeps `/` so the oracle does not invent the lie.

## Decision

Keep the 70 / 14% / 54% headline. This upgrades Cloudflare-class detection in the current harness. Do not recount the 70 until the whole table is rescored.
