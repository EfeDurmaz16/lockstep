# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Ralph loop restarted: max 120, promise READY only when criteria are true.

Level 1 Harbor: 13 scenarios, 4 published Python findings, 0 after fix.

Level 2: Polar, PokeAPI, OFF, CoinGecko, Octokit. Twilio/Cloudflare/stripe-python serialize offline. GitHub spec-ahead. GitLab, Discourse, PokeAPI evolution-chain have live field-removal true positives.

Level 3 customer sandbox: not achieved.

## STRONGEST EVIDENCE

Harbor detects planted Python lies. Polar official TS matches HTTP. Compare catches path encoding and JSON-vs-form.

Evolve live observe on foreign hosts:

| Pair | Predicted breaking | Gone | Spec-ahead |
| --- | ---: | ---: | ---: |
| GitHub 2022-11-28 → 2026-03-10 | 73 | 0 | 4 |
| GitLab v17 → v18 | 100 | 1 | 0 |
| Discourse 2026-07-23 → 07-29 | 4 | 3 | 0 |
| PokeAPI evolution-chain rename | 4 | 2 | 0 |

PokeAPI `/api/v2/evolution-chain/67/` has `region` / `base_form` and no `region_id` / `base_form_id`.

stripe-python 12.0.0 `serialize` still drops nested `APIResource` (`default_source` omitted). Offline only.

Wild headline stays 70 / 14% / 54%.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Can we show a live published-SDK miss without a foreign token?
2. Are GitLab's 99 removed operations real runtime 404s? `/api/v3/user` is 401, not 404.
3. Who pays for a recurring loop, not a one-shot audit?

## ACTIVE EXPERIMENTS

Live observe now scores removed GETs: 404 observed, 200 spec-ahead, 401 uncertain. Next: a published-SDK wire miss, or a public removed GET that is actually 404.

## IMPORTANT DISCOVERIES

Last-segment field checks lie when a sibling uses the same name. Stripe serialize skips `APIResource` children. GitLab removed `/api/v3/user` still 401s.

## KNOWN LIMITATIONS

No paying customer. Most SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST.

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

A live published-SDK behavioral miss.

## NEXT EXPERIMENT

Use the offline SDK hunt. Probe a public removed GET that returns 404. Do not recount the 70.

## READY CRITERIA STATUS

Not satisfied. Have predicted+observed evolve on three foreign hosts. Still missing: customer sandbox, live published-SDK miss, recurring commercial proof, agent bakeoff.
