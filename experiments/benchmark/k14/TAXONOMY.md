# K14 why they preferred the vendor

Reviewer words, grouped after the scores. The prompt and excerpt rule were not changed after seeing these replies.

MB is 3/13 (plaid, zendesk, digitalocean). Linear and Shopify were dropped before the run: no official REST OpenAPI.

Handwritten question: 4 of 39 votes named ours as handwritten. 23 named the vendor. 12 were unsure. Of the 27 decided votes, 15 percent named ours. That is below chance. Reviewers recognize the vendor as handwritten.

## Generalizable (candidates for later dx-spec rules)

Do not add these rules in this cycle. Record only.

1. Named methods, not operation ids.
   - opus on stripe: "B hides every signature behind a Parameters<> passthrough keyed by raw operation names."
   - grok on stripe: "B wraps a raw operation id."
   - opus on cloudflare: "some keys are friendly verbs and others are raw internal operation names, so callers cannot predict any of them."
   - sol on cloudflare: "A exposes unwieldy generated operation names."
   - grok on adyen: "B exposes raw POST names."
   - grok on clerk: "B is one raw operation."

2. Per-method docs and examples.
   - opus on openai: "A's per-method usage examples and clean create/retrieve naming beat B's snake_case keys and indirect signatures."
   - grok on openai: "A's documented create and retrieve beat quoted snake_case wrappers."
   - opus on square: "A explains the setup requirement and documents each parameter... B exposes one opaque create with no visible arguments."

3. Domain error types with fields callers can branch on.
   - sol on anthropic: "B preserves detailed response context through typed errors."
   - grok on anthropic: "B exposes abort, timeout, and typed error fields I can branch on."
   - opus on polar: "A gives narrowly typed error shapes... B's query types union everything with unknown."
   - grok on resend: "B gives real domain types instead of only error stubs."

4. The uniform generated stub is recognizable.
   - grok on plaid: "B is only generic errors."
   - grok on adyen: "B is the repeated stub."
   - opus on plaid: "B's repeated identical subclasses both smell like output."
   - opus on polar: "B repeats a fixed template."

## Taste (leave alone)

- Callback-style Twilio options versus typed errors (opus shipped ours; sol and grok shipped the vendor).
- Resend: opus and sol said both; grok shipped the vendor for domain types.
- DigitalOcean: two reviewers shipped ours because the vendor excerpt was an auth helper, not a resource module (fallback recorded in results.json).

## Wins

- plaid: opus and sol shipped ours. Vendor excerpt was a noisy generated type file.
- zendesk: opus and sol shipped ours. grok preferred the vendor show/update surface.
- digitalocean: opus and sol shipped ours. The vendor file was a fallback auth provider, recorded as fallback.

These three wins are not a claim that the kit beats those vendors' full SDKs. They are ship votes on the mechanical excerpts.
