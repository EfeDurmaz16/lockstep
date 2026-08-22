# Family 2 blind panel (P5)

Same frozen excerpt rule as K14/S7/C6: up to 30 resource lines and 30 error lines, no category backfill, anonymized.
A/B assignment is sha1(id)[0] % 2. Reviewers were not told which sample is generated. The prompt text was not changed.
Family 2 here is the parity list: openai, cloudflare, anthropic, polar, vercel. Vercel stands in for DigitalOcean. That substitution was frozen at P1. The C6 baseline 0/5 used DigitalOcean, not Vercel. The frozen picker still matches Polar to a model type and Anthropic to a reexport.

A pair counts only when a majority of reviewers ship ours.

## Selection

| Pair | Ours is |
| --- | --- |
| openai | B |
| cloudflare | A |
| anthropic | A |
| polar | B |
| vercel | A |

## Per-reviewer scores

| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship | Handwritten |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| opus | openai | 8 | 6 | 8 | 7 | a | unsure |
| opus | cloudflare | 5 | 6 | 4 | 5 | neither | unsure |
| opus | anthropic | 5 | 6 | 4 | 6 | b | unsure |
| opus | polar | 8 | 7 | 7 | 8 | both | unsure |
| opus | vercel | 4 | 8 | 4 | 7 | b | unsure |
| sol | openai | 8 | 7 | 8 | 8 | both | unsure |
| sol | cloudflare | 4 | 6 | 4 | 5 | b | unsure |
| sol | anthropic | 5 | 6 | 4 | 4 | neither | unsure |
| sol | polar | 7 | 6 | 6 | 8 | b | unsure |
| sol | vercel | 4 | 8 | 4 | 8 | b | unsure |
| grok | openai | 8 | 6 | 8 | 7 | a | a |
| grok | cloudflare | 4 | 7 | 3 | 6 | b | b |
| grok | anthropic | 5 | 6 | 3 | 4 | neither | b |
| grok | polar | 8 | 6 | 6 | 7 | both | unsure |
| grok | vercel | 3 | 7 | 3 | 7 | b | unsure |

## Spread and decoded ship

| Pair | Ours is | Ship | Handwritten | Readability spread | Ergonomics spread |
| --- | --- | --- | --- | --- | --- |
| openai | B | opus:theirs sol:both grok:theirs | opus:unsure sol:unsure grok:theirs | 6-8 | 7-8 |
| cloudflare | A | opus:neither sol:theirs grok:theirs | opus:unsure sol:unsure grok:theirs | 4-7 | 3-6 |
| anthropic | A | opus:theirs sol:neither grok:neither | opus:unsure sol:unsure grok:theirs | 5-6 | 3-6 |
| polar | B | opus:both sol:ours grok:both | opus:unsure sol:unsure grok:unsure | 6-8 | 6-8 |
| vercel | A | opus:theirs sol:theirs grok:theirs | opus:unsure sol:unsure grok:unsure | 3-8 | 3-8 |

## MB2

MB2 is **0/5**. Baseline was **0/5** (C6 S7 slice (openai, anthropic, cloudflare, polar, digitalocean)).
MBHW this run: **0/3** decided votes named ours (0 ours / 3 vendor / 12 unsure). S7 baseline was 1/31.

## why they preferred a side

- openai: opus: A's named resource classes with runnable copy-paste examples and a typed error hierarchy read cleaner than B's object-literal namespace with an inline anonymous response shape and a `{ ... }` placeholder example. / sol: Both offer clear resource methods, useful types, and practical errors. / grok: I would ship A because the methods have real examples and clear create/retrieve names.
- cloudflare: opus: A stacks three or four positional string path params in a row with lowercase snake type names like `access_single_response_9`, and B's excerpt is mostly stray interfaces plus a deeply generic error base, so neither surface is pleasant to call. / sol: B has clearer model names and a more coherent error surface. / grok: I would ship B because the types have real names instead of numbered schema leftovers.
- anthropic: opus: A leaks transport detail into the signature with an inline header bag typed `string | number | boolean` and a redundant passthrough wrapper, while B at least models error type and request identifiers as first-class readable fields. / sol: A exposes an unwieldy header argument while B barely shows the operation surface. / grok: I would ship neither: A exposes auth as a call header, and B has no operations.
- polar: opus: A documents every field with meaning and nullability, and B gives the thing callers actually want for a list endpoint: an async iterator for pagination with the old name kept and marked deprecated. / sol: B provides direct listing and convenient async pagination despite rough internal names. / grok: I would ship both: A for the grant model and domain error, B for list and paginate.
- vercel: opus: A inlines a huge anonymous return object with a seventeen-member string union and names a method after its own namespace, whereas B uses named request and response types and verb-first method names that scan instantly. / sol: B uses clear operation names and request objects instead of bulky inline signatures. / grok: I would ship B because read/update/delete are named methods, not a misnamed accessGroups update.

