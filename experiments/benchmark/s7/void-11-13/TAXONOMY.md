# S7 why they preferred the vendor

Reviewer words, grouped after the scores. The prompt and excerpt rule were not changed after seeing these replies.

MB is 11/13 (K14 baseline 3/13, K15 2/13). Linear and Shopify stay dropped: no official REST OpenAPI.

This is not a claim that the kit beats those vendors' full SDKs. The frozen excerpt rule puts error types first, then the first alphabetical resource, then truncates both sides to the same line count, cap 60. After S4 added NotFoundError and ConflictError, our error block is about 44 lines. Most pairs therefore show our error hierarchy and little or none of the resource module. Reviewers shipped catchable subclasses. They did not see `list`/`get`/`create` or `@example` on most pairs.

Handwritten question: 11 of 39 votes named ours. 22 named the vendor. 6 were unsure. Of the 33 decided votes, 33 percent named ours. That is still below chance. Reviewers still recognize the vendor as handwritten when the vendor excerpt has a resource.

## The four K14 causes after this run

1. Raw operation ids as names. Closed in the product for unique CRUD and path-verb actions. Collision still falls back to the sanitized id. The panel rarely saw names because the resource slice was cut off. Adyen still leaked `operationId` in a comment.

2. Per-method docs and examples. Closed in the product. Visible on the OpenAI loss: the vendor excerpt has a runnable call example; ours at 44 lines is errors only.

3. Domain error types. This is what the panel measured. Reviewers shipped status subclasses they can catch. Still partial: 404/409 are named; card and domain bodies are not. Stripe's vendor excerpt still wins on richer error fields when a resource is also visible.

4. The uniform generated stub. Still open. It is now the main thing the panel sees of ours.
   - grok on stripe: "B is a generic skeleton."
   - grok on clerk: "B is only a generic HTTP error tree."
   - opus on cloudflare: the compact hierarchy is usable, but it is the same template on every pair.

## Generalizable (do not add rules in this cycle)

1. Catchable error subclasses beat a single packed error type.
   - opus on stripe: "B gives a small catchable hierarchy."
   - grok on twilio: "I would not ship callback each() and untyped done when B offers a clear catchable error model."

2. A resource method plus an example still beats errors alone.
   - sol on openai: "A offers stronger error typing and a clear method example for callers."
   - grok on openai: "A gives a real resource plus abort and connection errors; B is cleaner to read but thinner."

3. Empty comment scaffolding is a tell.
   - opus on plaid: "A pads almost every field with an empty comment block."
   - grok on plaid: "A is a noisy model dump with empty comments."

4. The repeated error template is recognizable as machine output.
   - grok on clerk: "B is only a generic HTTP error tree."
   - grok on stripe: "B is a generic skeleton."

## Taste (leave alone)

- Twilio callbacks versus typed errors (all three shipped ours; two still named the vendor handwritten).
- Polar and Square: sol said both.
- DigitalOcean: vendor excerpt is still the fallback auth helper, recorded in results.json.

## Losses

- openai: sol and grok shipped the vendor. The vendor excerpt includes abort/connection errors and a method example. Ours is the error template at the line cap.
- clerk: grok shipped the vendor; sol said both. All three named the vendor handwritten. grok: "A gives a constructable model and specific failure reasons; B is only a generic HTTP error tree."

## Wins

Eleven pairs have a majority ship-ours vote. Most of those votes name the catchable error hierarchy, not a resource API. Do not read 11/13 as "we beat handwritten SDKs."
