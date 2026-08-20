# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Level 1 Harbor: 13 scenarios, 4 published Python findings, 0 after fix.

Level 2: Polar, PokeAPI, OFF, CoinGecko, Octokit. Twilio/Cloudflare offline. GitHub dated pair is spec-ahead. GitLab v17→v18 and Discourse 2026-07-23→07-29 have live true-positive field removals.

Level 3 customer sandbox: not achieved.

Ralph loop is active (max 80, promise READY only when criteria are true).

## STRONGEST EVIDENCE

Harbor detects planted Python lies. Polar official TS matches HTTP. Compare catches path encoding and JSON-vs-form.

Evolve live observe on foreign hosts:

| Pair | Predicted breaking | Gone | Spec-ahead |
| --- | ---: | ---: | ---: |
| GitHub 2022-11-28 → 2026-03-10 | 73 | 0 | 4 |
| GitLab v17 → v18 | 100 | 1 | 0 |
| Discourse 2026-07-23 → 07-29 | 4 | 3 | 0 |

Discourse `GET /site.json` on meta.discourse.org dropped `allowed_tags`, `allowed_tag_groups`, and `required_tag_groups[].name`. No token.

Wild headline stays 70 / 14% / 54%.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Can we show a live published-SDK miss without a foreign token?
2. Are GitLab's 99 removed operations real runtime 404s or spec cleanup?
3. Who pays for a recurring loop, not a one-shot audit?

## ACTIVE EXPERIMENTS

Path-aware live field observe. Next: a published-SDK wire miss. PokeAPI `region_id` → `region` is a real rename but needs a scenario id.

## IMPORTANT DISCOVERIES

Last-segment field checks lie when a sibling uses the same name. Walk `categories[].required_tag_groups[].name`. Live observe must not send `LOCKSTEP_TOKEN` by default. GitHub `rate` is still on the wire.

## KNOWN LIMITATIONS

No paying customer. Most SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST. Removed operations are predicted only.

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

A live published-SDK behavioral miss.

## NEXT EXPERIMENT

Offline stripe-python serialize, or PokeAPI evolution-chain rename with a scenario id. Do not recount the 70.

## READY CRITERIA STATUS

Not satisfied. Have predicted+observed evolve on two foreign hosts. Still missing: customer sandbox, live published-SDK miss, recurring commercial proof, agent bakeoff.
