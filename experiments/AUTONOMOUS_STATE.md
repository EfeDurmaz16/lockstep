# Autonomous State

## Product

Understand → Generate → Verify → Evolve.

One system. Harbor is a reference environment, not a customer.

## Current highest-leverage problem

A live published-SDK wire miss still needs a foreign token (Twilio SID, Cloudflare, Adyen, Clerk, Intercom). Predicted GitHub and Adyen pairs are real; observed impact on the foreign host is not.

## Current experiment

Wire-level request compare, messy OpenAPI, real version pairs.

## Last proven result

Compare now fails on JSON vs form body encoding (Twilio async class). httpx wire records request content. Twilio 9.11.0 confirmed offline: sync uses `json=`, async always `data=`. GitHub REST 2022-11-28 → 2026-03-10: 1220/1220 ops, predicted 73 breaking. Live `/rate_limit` still has `rate` under both version headers. Repo `has_downloads` already gone on both. Wild headline stays 70 / 14% / 54%.

## Current blocker

No paying customer. Twilio/Adyen/Clerk/Intercom/Cloudflare observed HTTP still need secrets.

## Next action

Live Twilio or Cloudflare if a token appears. GitLab v17→v18 if a loud op-churn pair is needed. Do not recount the 70.

## Important rejected ideas

- Competing A–H product theses
- Audit-only company
- Speakeasy language race
- Hosted control plane
- Blending filtered incident rates into 29%
- Treating empty Polar lists as failure
- Inventing a Polar SDK bug after a green compare
- Hitting Polar production after sandbox success
