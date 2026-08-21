# K15 why they preferred the vendor

Rerun of the frozen K14 panel after taxonomy items 1-4 became dx-spec rules and the generator emitted them. Same excerpt rule, same prompt, same three reviewer models. K14 artifacts were not overwritten.

MB is 2/13 (plaid, zendesk). That is down from K14's 3/13. DigitalOcean is no longer a win: the vendor excerpt is still the fallback auth helper, and two reviewers did not ship the new error-first sample.

Linear and Shopify stay dropped: no official REST OpenAPI.

Handwritten question: 2 of 39 votes named ours as handwritten. 25 named the vendor. 12 were unsure. Of the 27 decided votes, 7 percent named ours. Reviewers still recognize the vendor as handwritten.

## Applied from K14 (do not retune)

Named method signatures, per-method `@example`, branchable error fields, and distinct error subclasses are now TS-15 through TS-18. Reviewers no longer complain about `Parameters<>` passthrough or identical name-only stubs. The remaining losses are other reasons.

## Generalizable (candidates for later rules)

Do not add these rules in this cycle. Record only.

1. Domain verb, not a collapsed CRUD name.
   - opus on square: "B renames a domain registration call to a generic create."
   - grok on square: "registerDomain matches the job; B's create name and dummy example do not."

2. Example values that look seeded.
   - grok on stripe: "B's accept helper returns a lowercase type and uses dummy ids."
   - grok on openai: "B is flatter but filled with placeholder values."

3. Opaque generated type names.
   - opus on cloudflare: "A leans on numbered opaque type names."
   - grok on cloudflare: "A's numbered response types are hard to read."

4. Query types widened with unknown.
   - opus on polar: "B packs a huge union onto one line and widens it with unknown."
   - sol on polar: "B buries callers in noisy unions."

5. Leftover operation ids when the verb is not unique.
   - grok on clerk: "B's CreateActorToken name is leftover."

## Taste and excerpt artifacts (leave alone)

- Adyen: all three reviewers shipped neither.
- Twilio callbacks versus an errors-only excerpt (ours first resource had no callable surface in the truncated window).
- DigitalOcean: vendor file is still the fallback auth helper, recorded as fallback. The new error block cut off before a usable client surface.
- Resend: vendor excerpt is small interfaces; ours is mostly the error stack.

## Wins

- plaid: opus and sol shipped ours. grok said neither.
- zendesk: opus and sol shipped ours. grok preferred the vendor show/update surface.

These two wins are not a claim that the kit beats those vendors' full SDKs. They are ship votes on the mechanical excerpts.
