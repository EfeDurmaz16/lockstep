# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Ralph loop is active: max 150, promise READY only when criteria are true.

Level 1 Harbor: 13 scenarios, 4 published Python findings, 0 after fix.

Level 2: Polar, PokeAPI, OFF, CoinGecko, Octokit. Twilio/Cloudflare/stripe-python serialize offline. GitHub spec-ahead. GitLab, Discourse, PokeAPI evolution-chain have live field-removal true positives.

Live published-client miss (no token): `openfoodfacts` 5.3.0 unwraps the product envelope and searches `/cgi/search.pl` instead of `/api/v2/search`.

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

stripe-python 15.5.1 `serialize` drops nested `APIResource`. `requests.Session.send` is on the wire. Offline only. Not added to the 70.

`openfoodfacts` 5.3.0 vs live HTTP: envelope unwrap on product get; `text_search` hits `/cgi/search.pl`. Not added to the 70.

Generated TypeScript emits named interfaces (`User`, recursive `Node`). Generated Python emits TypedDicts and return annotations. `lockstep help` shows the product loop instead of the lab dump.

Wild headline stays 70 / 14% / 54%.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Is envelope unwrap enough for a buyer, or do they only pay for silent request bugs?
2. Are GitLab's 99 removed operations real runtime 404s? `/api/v3/user` is 401, not 404.
3. Who pays for a recurring loop, not a one-shot audit?

## ACTIVE WORK

Envelope unwrap is a first-class compare cause. OFF 5.3.0 is the live no-token published-client miss. Generated CLI/MCP quality landed earlier. No model bakeoff.

## IMPORTANT DISCOVERIES

Last-segment field checks lie when a sibling uses the same name. Stripe serialize skips `APIResource` children. GitLab removed `/api/v3/user` still 401s. `spawnSync` against a Node server deadlocks the event loop.

## KNOWN LIMITATIONS

No paying customer. Most SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST. Generated CLI/MCP untested with a real agent.

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

A live published-client request bug that changes HTTP, not only return shape.

## NEXT HIGHEST-VALUE OBJECTIVE

Use the product like an API team on Harbor: inspect, generate, check, diff --observe. Then hunt a no-token request-path or body miss beyond OFF search.

## READY CRITERIA STATUS

Not satisfied. Have a live no-token published-client miss (OFF envelope + cgi search path). Still missing: customer sandbox, recurring commercial proof, model bakeoff.
