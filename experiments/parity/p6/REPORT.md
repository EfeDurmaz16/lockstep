# Family 3 blind panel (P6)

Same frozen excerpt rule as K14/S7/C6: up to 30 resource lines and 30 error lines, no category backfill, anonymized.
A/B assignment is sha1(id)[0] % 2. Reviewers were not told which sample is generated. The prompt text was not changed.
Family 3 is the S7 handwritten-mature slice: stripe, twilio. Slack and Octokit were not in S7.

A pair counts only when a majority of reviewers ship ours.

## Selection

| Pair | Ours is |
| --- | --- |
| stripe | B |
| twilio | B |

## Per-reviewer scores

| Reviewer | Pair | Read A | Read B | Erg A | Erg B | Ship | Handwritten |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| opus | stripe | 8 | 7 | 6 | 8 | b | a |
| opus | twilio | 8 | 5 | 7 | 5 | a | a |
| sol | stripe | 7 | 5 | 7 | 5 | a | a |
| sol | twilio | 7 | 4 | 6 | 4 | a | a |
| grok | stripe | 8 | 6 | 7 | 6 | a | a |
| grok | twilio | 7 | 4 | 7 | 4 | a | a |

## Spread and decoded ship

| Pair | Ours is | Ship | Handwritten | Readability spread | Ergonomics spread |
| --- | --- | --- | --- | --- | --- |
| stripe | B | opus:ours sol:theirs grok:theirs | opus:theirs sol:theirs grok:theirs | 5-8 | 5-8 |
| twilio | B | opus:theirs sol:theirs grok:theirs | opus:theirs sol:theirs grok:theirs | 4-8 | 4-7 |

## MB3

MB3 is **0/2**. Baseline was **0/2** (C6 S7 slice (stripe, twilio)).
MBHW this run: **0/6** decided votes named ours (0 ours / 6 vendor / 0 unsure). S7 baseline was 1/31.

## why they preferred a side

- stripe: opus: Sample A documents every field well but exposes one flat error type with optional fields, while Sample B gives typed error subclasses that callers can catch directly, which matters more day to day. / sol: Sample A has clearer types, naming, and documentation. / grok: A has named types, a params object, and useful docs; B’s AcceptAcceptBody and Promise<quote> are awkward even though its error subclasses are cleaner.
- twilio: opus: Sample A reads as a coherent typed surface with named option interfaces, while Sample B inlines a large response object and uses awkward machine-derived names like a method called accounts on an accounts group. / sol: Sample A is easier to scan and avoids awkward method names. / grok: A’s status unions and create/update/list option types are usable; B’s versioned type names and accounts.accounts create path are not.

