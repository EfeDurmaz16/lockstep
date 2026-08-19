# Corpus campaign

Hypothesis: a random public OpenAPI file can be parsed and turned into TypeScript, Python, Go, CLI, and MCP files that compile.

## Run 1 (raw identifiers)

54 candidates. Every URL returned a document. Every document parsed. 3 minutes.

| Stage | Count | Rate |
| --- | --- | --- |
| Fetch | 54/54 | 100% |
| Parse | 54/54 | 100% |
| Generate | 53/54 | 98.1% |
| TypeScript compile | 30/54 | 55.6% |
| Python compile | 29/54 | 53.7% |
| Go compile | 48/54 | 88.9% |
| CLI compile | 49/54 | 90.7% |
| MCP compile | 53/54 | 98.1% |

Stripe (621 operations, 4.5 MB spec) is the generate miss: `Invalid string length` while serializing the IR. Mailchimp parsed with 0 operations because every path is a remote `$ref` URL, not an inline operation.

Compile misses are almost all dotted or dashed `operationId` values (`orders.create`, `list-posts`, `weather-forecast-apis_list_1`). Go still compiled because Go identifiers are always PascalCase.

## What we learned

1. Parse is not the product bottleneck. Identifier hygiene is.
2. A 100% parse rate is not a 100% usable-client rate.
3. Huge specs (Stripe) blow up if we inline the whole IR as JSON.
4. Some "OpenAPI" URLs are wrappers or remote-ref indexes (Mailchimp).

## Action

Sanitize identifiers. Omit huge `ir.json`. Rerun as run 2. Do not call run 1 a success.

## Run 2 (sanitized identifiers)

Same 54 snapshots. Mailchimp now counted as parse fail (0 operations, remote `$ref` paths).

| Stage | Run 1 | Run 2 |
| --- | --- | --- |
| Parse | 54/54 (100%) | 53/54 (98.1%) |
| Generate | 53/54 (98.1%) | 53/54 (98.1%) |
| TypeScript compile | 30/54 (55.6%) | 49/54 (90.7%) |
| Python compile | 29/54 (53.7%) | 51/54 (94.4%) |
| Go compile | 48/54 | 48/54 |

Stripe generate now passes. Remaining TypeScript misses: GitHub, Box, ElevenLabs, beehiiv. Remaining Python misses: Asana, Okta.

## What changed

Identifier sanitization is now the default. A compile rate that doubles after one fix is the first improvement loop.

Compile is still not execute. See `experiments/live/REPORT.md`.
