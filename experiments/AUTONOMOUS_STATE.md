# Autonomous State

## Product

Understand → Generate → Verify → Evolve.

One system. Harbor is a reference environment, not a customer.

## Current highest-leverage problem

Real spec-to-spec change with observed impact. Clerk Backend 2024-10-01 → 2026-05-12 is predicted only. CoinGecko is the next no-key Level 2 target.

## Current experiment

Level 2 published-client verification plus real API evolution.

## Last proven result

Polar Python `1.0.0a17` on 3.11: empty lists match HTTP; Organization extras are on the wire and absent from OpenAPI 2026-04. Official TS keeps them. Not a Polar SDK bug. Clerk predicted 39 breaking / 22 warning / 40 safe. Open Food Facts: official `get` unwraps `product`; generated product / attribute_groups / search matched HTTP. Cloudflare `path_template` still encodes `/`. Wild headline stays 70 / 14% / 54%.

## Current blocker

No paying customer. Clerk observed impact needs a Clerk secret.

## Next action

CoinGecko HTTP vs official SDK, or Intercom 2.14→2.16 predicted impact, or bundle multi-file OpenAPI `$ref`s.

## Important rejected ideas

- Competing A–H product theses
- Audit-only company
- Speakeasy language race
- Hosted control plane
- Blending filtered incident rates into 29%
- Treating empty Polar lists as failure
- Inventing a Polar SDK bug after a green compare
- Hitting Polar production after sandbox success
