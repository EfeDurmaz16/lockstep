# Autonomous State

## Product

Understand → Generate → Verify → Evolve.

One system. Harbor is a reference environment, not a customer.

## Current highest-leverage problem

Observed impact on a real dated spec pair still needs a foreign token. Wire URL compare exists; it is not yet run against a live published SDK incident.

## Current experiment

Wire-level request compare, messy OpenAPI, real version pairs.

## Last proven result

Request path encoding is compared (`%2F` vs `/`). `listAll` no longer invents cursors. Adyen Checkout 70→71 predicted 32 breaking (DonationPaymentRequest 75→43 fields). DigitalOcean `$ref` tree: thin 4 resources, bundled 55. CLI `generate` emitted broken `replace(//$, "")` after `tsc`; fixed. Octokit `@octokit/rest` 21: 2/2 public GETs matched HTTP including wire URL. Adapter unwraps `{ data, status, headers }` and looks under `rest`. Wild headline stays 70 / 14% / 54%.

## Current blocker

No paying customer. Adyen/Clerk/Intercom observed impact need secrets.

## Next action

A live published-SDK wire miss (Twilio form-encode or Cloudflare with a token). Observed Adyen/Clerk/Intercom if a key appears.

## Important rejected ideas

- Competing A–H product theses
- Audit-only company
- Speakeasy language race
- Hosted control plane
- Blending filtered incident rates into 29%
- Treating empty Polar lists as failure
- Inventing a Polar SDK bug after a green compare
- Hitting Polar production after sandbox success
