# Autonomous State

## Product

Understand → Generate → Verify → Evolve.

One system. Harbor is a reference environment, not a customer.

## Current highest-leverage problem

Official Polar Python (`polar-sdk` preview) is not executed yet. Next no-key Level 2 is PokeAPI.

## Current experiment

Polar sandbox published-client verification.

## Last proven result

Polar sandbox: 19/19 HTTP 2xx reads. Official `@polar-sh/sdk@next` 1.0.0-alpha.17: 19/19 values matched HTTP with fetch wire traces. Generated TypeScript matched live `organizations.list`. Generated Python was 403 until User-Agent `lockstep-generated/0.1`. Polar 2026-04 vs 2026-10 predicted 0 changes (same 186 ops). Wild headline stays 70 / 14% / 54%.

## Current blocker

Official Polar Python not installed. No paying customer.

## Next action

`pip install --pre polar-sdk` and compare `polar.v2026_04.Polar(..., environment="sandbox")` to HTTP. Then PokeAPI HTTP plus `pokedex-promise-v2`.

## Important rejected ideas

- Competing A–H product theses
- Audit-only company
- Speakeasy language race
- Hosted control plane
- Blending filtered incident rates into 29%
- Treating empty Polar lists as failure
- Inventing a Polar SDK bug after a green compare
- Hitting Polar production after sandbox success
