# Final blind panel (R4 / MBF)

Date 2026-08-22.

The picker changed once. Earlier MB numbers compared different resources when the two sides did not share a first name.
This run takes the alphabetically first resource that exists on both sides. Empty intersection is NOT COMPARABLE.
Prompt, A/B rule, line caps, and reviewers are the frozen K14 text. This is the last panel of the project.

Previous numbers measured with a mismatched picker: K14 3/13, K15 2/13, S7 2/13, P4 MB2 1/5, P5 MB2 0/5, P6 MB3 0/2.

## Selection

| Pair | Family | Ours is | Old first-ours | Shared resource | Comparable |
| --- | --- | --- | --- | --- | --- |
| openai | 2 | B | admin-api-keys | audio | yes |
| cloudflare | 2 | A | access-application-scoped-policies | account | yes |
| anthropic | 2 | A | ack-beta-true | files | yes |
| polar | 2 | B | benefit-grants | benefit-grants | yes |
| vercel | 2 | A | access-groups | access-groups | yes |
| elevenlabs | 2 | A | access-all | audio-isolation | yes |
| stripe | 3 | B | accept | account | yes |
| twilio | 3 | B | api20100401account | none | NOT COMPARABLE |

## Per-reviewer scores

| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship | Handwritten |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| opus | openai | 8 | 4 | 8 | 4 | a | a |
| opus | cloudflare | 5 | 7 | 5 | 7 | b | b |
| opus | anthropic | 4 | 8 | 3 | 9 | b | b |
| opus | polar | 7 | 6 | 6 | 7 | a | unsure |
| opus | vercel | 3 | 8 | 4 | 8 | b | unsure |
| opus | elevenlabs | 5 | 7 | 3 | 8 | b | b |
| opus | stripe | 7 | 5 | 7 | 4 | a | a |
| sol | openai | 8 | 4 | 8 | 4 | a | a |
| sol | cloudflare | 7 | 8 | 6 | 8 | b | b |
| sol | anthropic | 5 | 9 | 4 | 9 | b | b |
| sol | polar | 8 | 7 | 7 | 8 | both | a |
| sol | vercel | 4 | 9 | 4 | 9 | b | b |
| sol | elevenlabs | 6 | 8 | 4 | 9 | b | b |
| sol | stripe | 8 | 4 | 8 | 3 | a | a |
| grok | openai | 8 | 5 | 8 | 6 | a | a |
| grok | cloudflare | 6 | 7 | 6 | 7 | b | unsure |
| grok | anthropic | 4 | 8 | 3 | 9 | b | b |
| grok | polar | 8 | 7 | 7 | 8 | both | b |
| grok | vercel | 5 | 7 | 5 | 6 | b | unsure |
| grok | elevenlabs | 4 | 8 | 3 | 8 | b | b |
| grok | stripe | 8 | 4 | 8 | 3 | a | a |

## Spread and decoded ship

| Pair | Ours is | Ship | Handwritten | Readability spread | Ergonomics spread |
| --- | --- | --- | --- | --- | --- |
| openai | B | opus:theirs sol:theirs grok:theirs | opus:theirs sol:theirs grok:theirs | 4-8 | 4-8 |
| cloudflare | A | opus:theirs sol:theirs grok:theirs | opus:theirs sol:theirs grok:unsure | 5-8 | 5-8 |
| anthropic | A | opus:theirs sol:theirs grok:theirs | opus:theirs sol:theirs grok:theirs | 4-9 | 3-9 |
| polar | B | opus:theirs sol:both grok:both | opus:unsure sol:theirs grok:ours | 6-8 | 6-8 |
| vercel | A | opus:theirs sol:theirs grok:theirs | opus:unsure sol:theirs grok:unsure | 3-9 | 4-9 |
| elevenlabs | A | opus:theirs sol:theirs grok:theirs | opus:theirs sol:theirs grok:theirs | 4-8 | 3-9 |
| stripe | B | opus:theirs sol:theirs grok:theirs | opus:theirs sol:theirs grok:theirs | 4-8 | 3-8 |

NOT COMPARABLE: twilio.


## MBF

MBF is **0/7** comparable pairs. A pair counts only when a majority of reviewers ship ours.
Skipped: twilio.
Wins: none. Losses: openai, cloudflare, anthropic, polar, vercel, elevenlabs, stripe.
MBHW this run: **1/17** decided votes named ours (1 ours / 16 vendor / 4 unsure).

Earlier MB numbers stay in the record and are mismatched-picker measurements. Do not retune this panel.

## why they preferred a side

- openai: opus: A documents its behavior and failure modes precisely, while B leaks half-formed inline shapes and useless `| unknown` unions. / sol: A is coherent, typed, and well documented. / grok: A is what I would ship because the helpers and errors are documented enough to call safely.
- cloudflare: opus: B gives a typed error hierarchy with commented fields; A is a thin stub whose Object.assign hides which fields actually get set. / sol: B provides a richer and safer error contract. / grok: B is what I would ship because the error types cover abort, connect, and timeout cases.
- anthropic: opus: A exposes raw operation ids like `delete_file_v1_files_file_id_delete` and per-call header bags, while B gives short verbs and built-in paging. / sol: B has clear methods, pagination, and useful examples. / grok: B is what I would ship because the file methods have normal names and page for you.
- polar: opus: A's field docs read cleanly but carry schema noise, and B's paging is nice yet shipped alongside a same-day deprecated duplicate. / sol: Both expose useful types and workable caller surfaces. / grok: I would ship both: A for typed domain errors, B for list and paginate.
- vercel: opus: A inlines a huge anonymous response and names an update method after its own namespace; B uses named request and response types. / sol: B replaces bulky signatures with clear domain methods. / grok: B is what I would ship because update and delete have names you can actually call.
- elevenlabs: opus: A returns `Promise<unknown>` for the one call it exposes, while B types a byte stream and lists what it can throw. / sol: B returns a useful stream and documents failures. / grok: B is what I would ship because convert returns a byte stream instead of unknown.
- stripe: opus: A models the resource and its error data carefully; B offers a paginator over a single-object fetch and yields `unknown`. / sol: A has precise models and actionable error details. / grok: A is what I would ship because the account model and error fields are complete enough to use.

