# Family 2 blind panel (P4)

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
| opus | openai | 8 | 7 | 8 | 7 | a | unsure |
| opus | cloudflare | 5 | 7 | 5 | 7 | b | unsure |
| opus | anthropic | 5 | 6 | 6 | 6 | b | unsure |
| opus | polar | 7 | 7 | 6 | 8 | b | b |
| opus | vercel | 4 | 8 | 5 | 8 | b | unsure |
| sol | openai | 8 | 7 | 8 | 8 | a | unsure |
| sol | cloudflare | 5 | 7 | 4 | 5 | neither | b |
| sol | anthropic | 3 | 7 | 2 | 3 | neither | b |
| sol | polar | 8 | 6 | 6 | 8 | b | a |
| sol | vercel | 4 | 8 | 4 | 8 | b | b |
| grok | openai | 8 | 6 | 8 | 6 | a | a |
| grok | cloudflare | 4 | 7 | 4 | 5 | neither | b |
| grok | anthropic | 3 | 6 | 3 | 4 | neither | b |
| grok | polar | 8 | 6 | 6 | 7 | b | unsure |
| grok | vercel | 4 | 7 | 3 | 7 | b | unsure |

## Spread and decoded ship

| Pair | Ours is | Ship | Handwritten | Readability spread | Ergonomics spread |
| --- | --- | --- | --- | --- | --- |
| openai | B | opus:theirs sol:theirs grok:theirs | opus:unsure sol:unsure grok:theirs | 6-8 | 6-8 |
| cloudflare | A | opus:theirs sol:neither grok:neither | opus:unsure sol:theirs grok:theirs | 4-7 | 4-7 |
| anthropic | A | opus:theirs sol:neither grok:neither | opus:unsure sol:theirs grok:theirs | 3-7 | 2-6 |
| polar | B | opus:ours sol:ours grok:ours | opus:ours sol:theirs grok:unsure | 6-8 | 6-8 |
| vercel | A | opus:theirs sol:theirs grok:theirs | opus:unsure sol:theirs grok:unsure | 4-8 | 3-8 |

## MB2

MB2 is **1/5**. Baseline was **0/5** (C6 S7 slice (openai, anthropic, cloudflare, polar, digitalocean)).
MBHW this run: **1/8** decided votes named ours (1 ours / 7 vendor / 7 unsure). S7 baseline was 1/31.

## why they preferred a side

- openai: opus: A reads cleaner with per-method examples and a coherent error hierarchy, while B leaks an inline anonymous return type and builds fields through a loose object assignment. / sol: A has clearer naming, examples, and error contracts. / grok: A has real examples, camelCase params, and a clearer error model.
- cloudflare: opus: A chains three bare string path parameters in an inconsistent order and returns types with numeric suffix names, which is easy to misuse; B names its types clearly. / sol: A leaks poor schema names while B hides the useful operations. / grok: A is hard to call safely; B shows almost no methods.
- anthropic: opus: A exposes a single oddly named method with a header bag typed inline, and B shows almost no call surface, so B wins only on cleaner error typing. / sol: A has an opaque method and unwieldy headers while B exposes no operation. / grok: A's method name is unusable; B has no operations.
- polar: opus: B gives a real async iterator for paging plus a documented deprecation path, which matters more day to day than A's well documented field types. / sol: B offers a clear paginated workflow despite rough internal names. / grok: B gives list and paginate; A is mostly types.
- vercel: opus: A inlines a long literal union and names an update method the same as its own group, while B has clear verbs and named request and response types. / sol: B uses clear operation names and compact request and response types. / grok: B has named methods; A's update is misnamed.

