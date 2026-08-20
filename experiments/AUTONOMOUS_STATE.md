# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Ralph loop is active: max 150, promise READY only when criteria are true.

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

stripe-python 15.5.1 `serialize` drops nested `APIResource`. `requests.Session.send` is on the wire. Offline only. Not added to the 70.

Generated TypeScript now emits named interfaces (`User`, recursive `Node`). `lockstep help` shows the product loop instead of the lab dump.

Wild headline stays 70 / 14% / 54%.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Can we show a live published-SDK miss without a foreign token?
2. Are GitLab's 99 removed operations real runtime 404s? `/api/v3/user` is 401, not 404.
3. Who pays for a recurring loop, not a one-shot audit?

## ACTIVE WORK

Named TS types and grouped CLI help landed. Python generated types are still `dict[str, object]`. No agent bakeoff.

## IMPORTANT DISCOVERIES

Last-segment field checks lie when a sibling uses the same name. Stripe serialize skips `APIResource` children. GitLab removed `/api/v3/user` still 401s. `spawnSync` against a Node server deadlocks the event loop.

## KNOWN LIMITATIONS

No paying customer. Most SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST. Generated Python types are coarse. Generated CLI/MCP untested with a real agent.

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

A live published-SDK behavioral miss, or Python types that match the new TypeScript names.

## NEXT HIGHEST-VALUE OBJECTIVE

Emit Python TypedDicts from the same named IR schemas. Then use the product like a developer on Harbor and PokeAPI.

## READY CRITERIA STATUS

Not satisfied. Have predicted+observed evolve on three foreign hosts. Still missing: customer sandbox, live published-SDK miss, recurring commercial proof, agent bakeoff, Python type quality.
