# Kit benchmark

Generated 2026-08-21 by kit-benchmark-0.1.

Ours is generated from each vendor public spec (sliced to 16 operations for generate, score, and check).
Theirs is the installed npm package scored with the same standard rubric.
Proof is `lockstep check` against our reference server, not the vendor live API.
The blind panel saw anonymized excerpts and was not told which side is generated.

## Column 1. Rubric

| Pair | Ours (standard) | Ours (house) | Theirs (standard) | Gap |
| --- | ---: | ---: | ---: | ---: |
| stripe | 91.7 | 92.9 | 82.6 | 9.1 |
| polar | 84.8 | 85.4 | 78.3 | 6.5 |
| cloudflare | 91.7 | 92.9 | 91.3 | 0.4 |
| square | 87 | 87.5 | 79.2 | 7.8 |
| adyen | 86.7 | 87.2 | 73.7 | 13.0 |

## Column 2. Proof

| Pair | Spec ops | Slice ops | Claims | First break |
| --- | ---: | ---: | --- | --- |
| stripe | 621 | 16 | pass | 1:ok 2:ok 3:ok 4:ok |
| polar | 186 | 16 | pass | 1:ok 2:ok 3:ok 4:ok |
| cloudflare | 3334 | 16 | pass | 1:ok 2:ok 3:ok 4:ok |
| square | 334 | 16 | pass | 1:ok 2:ok 3:ok 4:ok |
| adyen | 28 | 12 | pass | 1:ok 2:ok 3:ok 4:ok |

## Column 3. Blind panel

Scores are 1-10. Ship is which sample the reviewer would ship. A/B assignment is per pair and recorded in results.json.

| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| opus | stripe | 4 | 5 | 6 | 5 | neither |
| opus | polar | 8 | 4 | 8 | 4 | a |
| opus | cloudflare | 3 | 6 | 3 | 7 | b |
| opus | square | 7 | 4 | 8 | 4 | a |
| opus | adyen | 7 | 4 | 4 | 5 | neither |
| sol | stripe | 4 | 6 | 4 | 6 | b |
| sol | polar | 9 | 5 | 9 | 5 | a |
| sol | cloudflare | 4 | 7 | 5 | 8 | b |
| sol | square | 9 | 5 | 9 | 6 | a |
| sol | adyen | 8 | 4 | 6 | 4 | a |
| grok | stripe | 4 | 6 | 6 | 4 | a |
| grok | polar | 8 | 5 | 8 | 5 | a |
| grok | cloudflare | 3 | 5 | 3 | 6 | b |
| grok | square | 9 | 4 | 9 | 4 | a |
| grok | adyen | 8 | 3 | 5 | 2 | a |

Decoded ship (A/B flipped per pair; oursFirst is in results.json):

| Pair | Ours is | Ship votes |
| --- | --- | --- |
| stripe | B | opus:neither sol:ours grok:theirs |
| polar | B | opus:theirs sol:theirs grok:theirs |
| cloudflare | A | opus:theirs sol:theirs grok:theirs |
| square | B | opus:theirs sol:theirs grok:theirs |
| adyen | B | opus:neither sol:theirs grok:theirs |

## Remaining gap

Rubric: we score higher on stripe, polar, cloudflare, square, adyen. That column is a regex over source text. It is not a ship vote.
Rubric: no pair outscores us on the standard column.
Proof: claim 1 through claim 4 pass on all five vendor slices against the reference server.
Proof is only against the reference server built from the spec. It does not say their published client matches live HTTP.
Python: lockstep check now runs the async client as well as sync. The rubric PY rules are regex over the same sdk.py. The blind panel was TypeScript excerpts and was not re-run for async.
Blind panel: Polar, Cloudflare, Square, and Adyen ship votes go to the vendor. Stripe is split (neither / ours / theirs). The rubric said we won all five. The panel did not.
The panel was not asked which sample they believed was handwritten. STEERING asked for that. Treat this as a weaker taste check, not a finished integrity test.

- stripe: parsed 621 operations from experiments/benchmark/specs/stripe.spec; slice 16 operations on customers, charges, products, accept, account, account-links, account-sessions; vendor standard 82.6; check pass
- polar: parsed 186 operations from experiments/benchmark/specs/polar.spec; slice 16 operations on customers, products, orders, checkouts; vendor standard 78.3; check pass
- cloudflare: parsed 3334 operations from experiments/benchmark/specs/cloudflare.spec; slice 16 operations on accounts, user, zero-trust-accounts, account-user-group-members, account-user-groups; vendor standard 91.3; check pass
- square: parsed 334 operations from experiments/benchmark/specs/square.spec; slice 16 operations on customers, payments, orders, catalog, customersegments; vendor standard 79.2; check pass
- adyen: parsed 28 operations from corpus/raw/adyen-checkout.json; slice 12 operations on payments, donations, modifications, orders, payment-links, recurring, utility; vendor standard 73.7; check pass
