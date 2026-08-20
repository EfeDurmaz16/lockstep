# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Level 1 Harbor: 13 scenarios, 4 published Python findings, 0 after fix.

Level 2: Polar, PokeAPI, OFF, CoinGecko, Octokit. Twilio/Cloudflare offline. GitHub dated pair is spec-ahead. GitLab v17→v18 has a live true-positive field removal.

Level 3 customer sandbox: not achieved.

Ralph loop is active (max 80, promise READY only when criteria are true).

## STRONGEST EVIDENCE

Harbor detects planted Python lies. Polar official TS matches HTTP. Compare catches path encoding and JSON-vs-form.

Evolve: GitHub 2022-11-28 → 2026-03-10 predicted 73 breaking, live observe 0 gone / 4 spec-ahead. GitLab v17→v18 predicted 100 breaking, live observe 1 gone (`note.attachment` on public project events). First foreign-host true positive for a predicted response field removal.

Wild headline stays 70 / 14% / 54%.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Can we show a live published-SDK miss without a foreign token?
2. Are GitLab's 99 removed operations real runtime 404s or spec cleanup?
3. Who pays for a recurring loop, not a one-shot audit?

## ACTIVE EXPERIMENTS

Live `diff --observe --base-url` plus scenario path args. Next: a published-SDK wire miss, or probe one removed GitLab GET if it is public.

## IMPORTANT DISCOVERIES

Live observe must not send `LOCKSTEP_TOKEN` by default. Path-param GETs need `--scenarios`. GitHub `rate` is still on the wire. GitLab `note.attachment` is already gone.

## KNOWN LIMITATIONS

No paying customer. Most SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST. Removed operations are predicted only.

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

A live published-SDK behavioral miss, or observe a removed operation on a public GET.

## NEXT EXPERIMENT

Offline stripe-python serialize or a public GitLab removed GET. Do not recount the 70.

## READY CRITERIA STATUS

Not satisfied. Have predicted+observed evolve on a foreign host. Still missing: customer sandbox, live published-SDK miss, recurring commercial proof, agent bakeoff.
