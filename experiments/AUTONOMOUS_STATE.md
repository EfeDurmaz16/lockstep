# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Level 1 Harbor: 13 scenarios, 4 published Python findings, 0 after fix.

Level 2: Polar, PokeAPI, OFF, CoinGecko, Octokit. Twilio/Cloudflare offline. GitHub dated pair now has live observe scores.

Level 3 customer sandbox: not achieved.

Ralph loop is active (max 80, promise READY only when criteria are true).

## STRONGEST EVIDENCE

Harbor detects planted Python lies. Polar official TS matches HTTP. Compare catches path encoding and JSON-vs-form. Dated pairs: Clerk, Intercom, Adyen 70→71, GitHub 2022-11-28 → 2026-03-10 (73 breaking). Live observe against api.github.com: 0 gone, 4 spec-ahead. Wild headline stays 70 / 14% / 54%.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Can we observe a field removal that is actually gone on a live host (true positive)?
2. Can we show a live published-SDK miss without a foreign token?
3. Who pays for a recurring loop, not a one-shot audit?

## ACTIVE EXPERIMENTS

Live `diff --observe --base-url`. Next: a dated pair whose public GET already dropped a predicted field, or GitLab v17→v18 op churn.

## IMPORTANT DISCOVERIES

Default `--observe` only sees request failures on the after-spec mock. Live mode GETs predicted `field-removed` on no-path-param operations. Forwarding `LOCKSTEP_TOKEN` to a foreign host 401s the probes; token is opt-in via `--token`. GitHub `rate` is still on the wire. Spec ahead of runtime.

## KNOWN LIMITATIONS

No paying customer. Most live SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST and skips path-param GETs (`/repos/{owner}/{repo}`).

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

Find a real version pair where a predicted response field is already gone on a public GET.

## NEXT EXPERIMENT

GitLab v17→v18 predicted diff, then live GET `/api/v4/projects/278964` if a field-removed is probeable. Or Docker Hub / PokeAPI additive pairs only if they test observe scoring.

## READY CRITERIA STATUS

Not satisfied. Missing: customer sandbox, live published-SDK miss, a live true-positive field removal, recurring commercial proof, agent bakeoff.
