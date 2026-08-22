# Rival B-model (R2)

Date 2026-08-22.

Declared before the run in `DECLARE.md`. Three pairs: Cloudflare Stainless, Polar Speakeasy, ElevenLabs Fern. Same three agents (opus, sol, grok), same A/B rule, same cursor key `list`. Naming only. No HTTP.

Place these numbers next to handwritten B-model after the pager rename: lockstep **21/27** vs handwritten **27/27**.

## Headline

| Slice | Lockstep | Generator | Wrong guesses (ours / theirs) |
| --- | ---: | ---: | --- |
| Cloudflare Stainless | 18/18 | 15/18 | 3 / 0 |
| Polar Speakeasy | 15/15 | 15/15 | 0 / 0 |
| ElevenLabs Fern | 20/21 | 17/21 | 6 / 5 |
| Raw total | **53/54** | **47/54** | 9 / 5 |

Raw total is not the comparable total. Nested tasks on Cloudflare and ElevenLabs had no vendor mapped method, so vendor cells fail and ours can still complete. Drop those six vendor-empty tasks from both sides:

| Slice | Lockstep | Generator |
| --- | ---: | ---: |
| Cloudflare mapped | 15/15 | 15/15 |
| Polar mapped | 15/15 | 15/15 |
| ElevenLabs mapped | 17/18 | 17/18 |
| Mapped total | **47/48** | **47/48** |

MU2 comparable: tie. The one Lockstep miss is opus on ElevenLabs cursor: `convaiAgentTesting.paginate` instead of `list`. Same class of miss as Stripe and Slack after the pager rename. The one generator miss is grok on Fern create-read: `conversationalAi.agentsPlatform.create` instead of `conversationalAi.conversations.tags.create`.

Do not read the raw 53/54 as a win over Stainless, Speakeasy, or Fern.

## Spread, not only the mean

| Reviewer | Cloudflare ours | Cloudflare theirs | Polar ours | Polar theirs | Fern ours | Fern theirs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| opus | 6/6 | 5/6 | 5/5 | 5/5 | 6/7 | 6/7 |
| sol | 6/6 | 5/6 | 5/5 | 5/5 | 7/7 | 6/7 |
| grok | 6/6 | 5/6 | 5/5 | 5/5 | 7/7 | 5/7 |

Polar is flat. Cloudflare vendor misses are the empty nested key on every agent. Fern is the only pair with a real mapped miss on each side.

## Misses

| Pair | Side | Reviewer | Kind | Guess | Key |
| --- | --- | --- | --- | --- | --- |
| cloudflare | stainless | all three | nested | various zero-trust names | none mapped |
| elevenlabs | fern | all three | nested | agentsInsights / topics | none mapped |
| elevenlabs | lockstep | opus | cursor | `convaiAgentTesting.paginate` | `convaiAgentTesting.list` |
| elevenlabs | fern | grok | create-read | `conversationalAi.agentsPlatform.create` | `conversationalAi.conversations.tags.create` |

The cursor key stayed `list`. Do not flip it to `paginate`. Do not re-run.

## Next to handwritten

| Comparison | Lockstep | Other |
| --- | ---: | ---: |
| Stripe + Slack after pager rename | 21/27 | 27/27 handwritten |
| Commercial generators, mapped cells | 47/48 | 47/48 generators |
| Commercial generators, raw including empty vendor keys | 53/54 | 47/54 generators |

We lose to handwritten-mature on naming. We do not lose to these three commercial-generator slices on mapped naming. We also do not beat them.
