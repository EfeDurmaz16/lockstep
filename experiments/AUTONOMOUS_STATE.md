# Autonomous State

## Product

Understand → Generate → Verify → Evolve.

One system. Harbor is a reference environment, not a customer.

## Current highest-leverage problem

Observed impact on a real dated spec pair (Clerk or Intercom) needs a foreign token. Official CoinGecko SDKs need a demo key.

## Current experiment

Level 2 published-client verification plus real API evolution.

## Last proven result

Polar Python `1.0.0a17` on 3.11: empty lists match HTTP; Organization extras are on the wire and absent from OpenAPI 2026-04. Official TS keeps them. Not a Polar SDK bug. Clerk predicted 39 breaking. Intercom 2.14→2.16 predicted 31 breaking, 81 added, 0 removed. Open Food Facts generated reads matched HTTP. Cloudflare `path_template` still encodes `/`. Wild headline stays 70 / 14% / 54%.

## Current blocker

No paying customer. Clerk/Intercom observed impact need secrets. CoinGecko official SDK needs a demo key. This IP hit CoinGecko 429.

## Next action

Wait out CoinGecko 429 and compare generated ping/price, or bundle multi-file OpenAPI `$ref`s, or reproduce Twilio content-type with a test account.

## Important rejected ideas

- Competing A–H product theses
- Audit-only company
- Speakeasy language race
- Hosted control plane
- Blending filtered incident rates into 29%
- Treating empty Polar lists as failure
- Inventing a Polar SDK bug after a green compare
- Hitting Polar production after sandbox success
