# S7 why they preferred the vendor

Reviewer words, grouped after the scores. The prompt was not changed after seeing these replies. The excerpt rule was changed once, before this run, because the shared 60-line cap was wrong.

MB is 2/13 (K14 baseline 3/13, K15 2/13, voided 11/13). Linear and Shopify stay dropped: no official REST OpenAPI.

The voided 11/13 run is archived in `void-11-13/`. That panel showed our error hierarchy and almost none of the resource module. This run gives each side up to 30 lines of the first alphabetical resource and 30 lines of errors, with shortfalls recorded instead of backfill.

This is not a claim that the kit beats those vendors' full SDKs. The honest number is the same as K15.

Handwritten question: 1 of 39 votes named ours. 30 named the vendor. 8 were unsure. Of the 31 decided votes, 3 percent named ours. Reviewers recognize the vendor as handwritten when they can see the resource.

## The four K14 causes after this run

1. Raw operation ids as names. Closed in the product for unique CRUD and path-verb actions. Still visible on the first alphabetical leftover: anthropic `ack-beta-true`, digitalocean `1-click-applications`, cloudflare path-concat names, plaid's one call named after the operation id.

2. Per-method docs and examples. Closed in the product and now visible. Reviewers still reject the examples: placeholder strings, unindented inline bodies, and `operationId` comments read as dumped, not authored.

3. Domain error types. Partial. 404/409 are named. Vendor excerpts still win when they carry domain fields (Stripe advice text, Clerk verification reasons, Polar subscription error, Cloudflare mechanism shapes).

4. The uniform generated stub. Still open. This is now the main thing the panel measures.
   - grok on stripe: "B's accept is usable but the filler example and inline types feel thin."
   - grok on openai: "B flattens the same ops and fills them with dummy strings."
   - opus on polar: "B repeats one enormous inline query type three times and unions several params with an open type that erases the constraint."

## Generalizable (do not add rules in this cycle)

1. A named params object beats an inline body literal.
   - opus on stripe: "B buries argument shapes in unindented inline object literals."
   - opus on openai: "B inlines the request body as a raw object literal that breaks indentation."

2. Placeholder examples are a tell.
   - grok on square: "B is a thin create with a filler example."
   - grok on openai: "dummy strings."

3. `unknown` on query fields or return types loses the typing argument.
   - sol on polar: "Sample B weakens most filters with unknown."
   - sol on clerk: "instead of unknown results."

4. `listAll` on a singleton is nonsense.
   - opus on zendesk: "A bolts a paging iterator onto a single-object settings endpoint and yields an untyped stream, which is nonsense."
   - grok on zendesk: "A invents listAll on a single settings object."

5. A leftover IR name in the public surface loses immediately.
   - opus on anthropic: "A leaks a mangled method name."
   - grok on digitalocean: "B's resource name is not something I would put in a public client."

## Taste (leave alone)

- Vendor file fallbacks recorded in results.json: Stripe AccountLinks vs our `quotes.accept`, Anthropic beta file, DigitalOcean auth helper, Resend index, Plaid api.ts.
- Adyen win is catchable classes versus quoted keys and attribute maps. Reviewers still named the vendor handwritten on that pair.
- Resend win is a callable key workflow versus structs only. One reviewer named ours handwritten.

## Losses

- stripe: all three shipped the vendor. Named params and domain error fields beat `quotes.accept` plus a filler example.
- openai: all three shipped the vendor. Nested admin resources and real examples beat flattened calls with dummy strings.
- anthropic: opus shipped the vendor; sol and grok said neither. The IR leftover name is unreadable. Vendor excerpt is errors only (shortfall recorded).
- twilio: all three shipped the vendor. Named option types beat a create method that repeats its namespace and a raw page object.
- plaid: sol shipped ours; opus and grok said neither. Not a majority. Vendor is an empty-doc field dump; ours is one templated call.
- cloudflare: all three shipped the vendor. Three bare strings and numbered types lose to nested policy shapes.
- square: all three shipped the vendor. Setup guidance and a named `registerDomain` beat a thin `create` with a filler example.
- polar: all three shipped the vendor. Date fields and a domain error beat `unknown` on every query field.
- zendesk: sol shipped the vendor; opus and grok said neither. `listAll` on account settings is the named defect.
- clerk: sol and grok shipped the vendor; opus said neither. Verification reasons and `fromJSON` beat `unknown` returns.
- digitalocean: all three shipped the vendor. The vendor excerpt is the recorded auth-helper fallback; ours is a mangled `1-click` name and an untyped promise.

## Wins

- adyen: all three shipped ours. `donations.create` plus catchable classes beat quoted keys and runtime attribute maps.
- resend: all three shipped ours. list/create/delete with response types beat a struct-only vendor excerpt.

Two pairs. Do not read 2/13, or the voided 11/13, as beating handwritten SDKs.
