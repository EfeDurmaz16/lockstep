# Semantic campaign

S1 remine unblocked adapt by reading `.d.ts` trees. Handwritten and Stainless now sit on both sides of the frozen split. S2–S6 landed from train only.

## S1 remine

| Family | Train vendors | Test vendors | Pairs |
| --- | --- | --- | --- |
| handwritten | slack 173 | stripe 549 | 722 |
| stainless-generated | cloudflare 3334 | openai 288 | 3622 |
| speakeasy-generated | polar 186 | vercel 19 | 205 |
| other | 11 vendors | 10 vendors | 5252 |

Eight zero-mapped vendors after remine: stripe 549/621, slack 173/174, twilio 197/197, zendesk 629/629, openai 288/288, cloudflare 3334/3334, replicate 36/36. SendGrid stayed 0/3. GitHub 1150/1221.

Baseline after remine, before S3: held-out MN 39/2451 (1.6%), held-out MNR 1392/2451 (56.8%).

Split rule unchanged: within each family, alphabetical, first ceil(n/2) train.

## S2 roles

Closed list from train: list, get, create, update, delete, action. Search and add are thin and stay action. See `docs/semantic-spec.md`.

Held-out MNR after classify: 1468/2451 (59.9%).

## S3 naming

Role leaf from handwritten plus Polar train, not Cloudflare HTTP verbs. Nested resources join parent plus entity. Trailing POST verbs become the method. Overlay can rename any surface.

Headline MN is handwritten held-out (Stripe) 107/549 (19.5%). Generated held-out: stainless 16/288 (5.6%), speakeasy 0/19, other 0/1595. Blended held-out 39/2451 → 123/2451 (5.0%) is demoted; that denominator is mostly other generators. Overall MN 342/9801 (3.5%). Slack train 124/173 is not a claim.

`retrieve` is not the GET name. That leaf is held-out Stripe. The overlay is how a customer ships it.

## S4–S6

NotFoundError (404) and ConflictError (409) plus the existing named errors. Each has a live HTTP test.

Every method doc carries `operationId` and an `@example`. Claim 4 still runs those examples.

`lockstep.yaml` `naming:` is the customer overlay. Generate twice, identical bytes.

## S7

The frozen K14 panel was re-run under `experiments/benchmark/s7/`. Same excerpt rule, same prompt, three reviewers. MB 2/13 → 11/13. Losses: openai, clerk.

The four K14 causes: (1) raw operation ids as names is closed for the unique CRUD and action-from-path case; fallback still uses the sanitized id on collision. (2) missing docs/examples is closed. (3) generic errors is partly closed (404/409 now named; card and domain bodies are not). This is what the panel measured. (4) uniform machine template is still open.

Do not read 11/13 as beating handwritten SDKs. After S4 the error block fills most of the 60-line cap, so reviewers mostly saw our error hierarchy. Handwritten votes: 11 ours / 22 vendor / 6 unsure. See `experiments/benchmark/s7/TAXONOMY.md`.
