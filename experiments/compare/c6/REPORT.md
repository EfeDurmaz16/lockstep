# C6 panel per family

Date 2026-08-22.

Same frozen excerpt rule as S7 / K14: up to 30 lines of the first alphabetical resource and up to 30 lines of the error type, both sides, no category backfill. A/B is `sha1(id)[0] % 2`. Three reviewers (opus, sol, grok). The handwritten question stays in the prompt. The prompt text was not changed.

Families 2, 3, and 4 reuse the S7 13-pair panel. That panel was not re-run. Family 1 had no S7 pair, so it is a new Harbor cell against `openapi-generator-ts` 7.19.0, documented defaults (`-g`, `-i`, `-o` only).

Pair id for family 1 is the first C1 free-generator opponent: `openapi-generator-ts`. Spec is Harbor. Ours is Sample A.

A pair counts as MB only when a majority of reviewers ship ours.

## Family MB

| Family | Source | Pairs | MB | Wins |
| --- | --- | ---: | ---: | --- |
| 1 free-generator | new Harbor cell | 1 | **1/1** | openapi-generator-ts |
| 2 commercial-generator | S7 slice | 5 | **0/5** | none |
| 3 handwritten-mature | S7 slice | 2 | **0/2** | none |
| 4 handwritten-small | S7 slice | 4 | **2/4** | adyen, resend |

S7 leftover, not a C1 opponent: square and zendesk, 0/2. Shopify and Linear stay dropped. Honest S7 MB stays **2/13**. C1-family MB across the four families is **3/12**. Do not replace 2/13 with 3/12.

## Family 1 selection

| Pair | First resource | Ours first | Ours res/err | Theirs res/err | Shortfall | Theirs error file | Theirs resource file | Fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| openapi-generator-ts | customers | A | 30/30 | 30/27 | 0+0/0+3 | experiments/compare/openapi-ts/harbor/models/ModelError.ts | experiments/compare/openapi-ts/harbor/models/Customer.js | no |

The frozen picker matched Harbor's first resource singular `customer` to OpenAPI Generator's `Customer.js` model, not `CustomersApi`. That is recorded. The excerpt rule was not changed after the score.

Command: `java -jar /tmp/lockstep-compare-openapi-generator-cli-7.19.0.jar generate -g typescript-fetch -i examples/harbor/openapi.yaml -o experiments/compare/openapi-ts/harbor`

## Family 1 scores

| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship | Handwritten |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| opus | openapi-generator-ts | 8 | 3 | 9 | 2 | a | unsure |
| sol | openapi-generator-ts | 7 | 4 | 8 | 3 | a | a |
| grok | openapi-generator-ts | 7 | 4 | 8 | 3 | a | unsure |

Decoded: ours is A. Ship opus:ours sol:ours grok:ours. Majority ship ours. MB 1/1.

Handwritten votes: 1 ours / 0 vendor / 2 unsure.

## Why family 1 shipped ours

- opus: A is a typed documented call surface with a real error hierarchy; B is untyped serialization plumbing.
- sol: A is a task-focused client surface with useful errors.
- grok: A is a typed resource client with catchable errors; B is only JSON helpers.

This is the free-generator comparison the panel had never asked. One Harbor pair is a thin sample. That thinness is the finding. Do not add a second spec after seeing the score.

## Families 2, 3, 4 (S7, not re-run)

See `experiments/benchmark/s7/REPORT.md` and `TAXONOMY.md`.

| Pair | Family | Ours is | Majority ship | MB |
| --- | --- | --- | --- | --- |
| openai | 2 | B | theirs | lose |
| anthropic | 2 | A | theirs (1 theirs / 2 neither) | lose |
| cloudflare | 2 | A | theirs | lose |
| polar | 2 | B | theirs | lose |
| digitalocean | 2 | B | theirs | lose |
| stripe | 3 | B | theirs | lose |
| twilio | 3 | B | theirs | lose |
| plaid | 4 | B | neither (1 ours / 2 neither) | lose |
| adyen | 4 | B | ours | win |
| resend | 4 | A | ours | win |
| clerk | 4 | B | theirs | lose |

## Taxonomy of reasons

1. Free-generator (family 1). The published-looking surface on our side is a resource client plus catchable errors. The jar excerpt, under the frozen file picker, is model serde and a one-field `ModelError`. Reviewers shipped the client. They did not agree it was handwritten.

2. Commercial-generator (family 2). Nested resources, named params, and domain error fields beat flattened calls, dummy examples, leftover IR names, and `unknown` query fields. Zero of five.

3. Handwritten-mature (family 3). Named params objects and domain error fields beat inline body literals and filler examples. Zero of two. Slack and Octokit were not in the S7 panel.

4. Handwritten-small (family 4). Two wins: Adyen catchable classes versus quoted keys; Resend callable keys versus structs. Two losses: Plaid no majority; Clerk verification models beat `unknown` returns.

S7 causes 1-4 still hold for families 2-4. Family 1 does not retire cause 4 (the uniform generated stub). Reviewers still saw dummy examples and `operationId` comments on our side.

Do not start C7 in this cycle.
