# What parity did and did not buy

R4 note: every MB2 and MB3 number below used a mismatched picker. The two sides were not required to share a resource name. The repaired number is MBF in `experiments/rival/final-panel/`.

Compare C7 was already closed. This campaign changed the TypeScript surface, then re-ran the frozen blind panel. It did not change the excerpt rule, the vendor list, or the A/B assignment.

Primary target was family 2 from 0/5 to at least 3/5. That target was missed. Family 3 was reported once and not chased.

## Numbers

| Metric | Baseline | P4 | Latest |
| --- | --- | --- | --- |
| MB2 (family 2 ship-ours majority) | 0/5 | 1/5 | **0/5** |
| MB3 (family 3 ship-ours majority) | 0/2 | not run | **0/2** |
| MBHW (decided handwritten = ours) | 1/31 (S7) | 1/8 | 0/3 (P5), 0/6 (P6) |
| MD | 86.9 | held | held |
| MN held-out agree | > 39 | held | held |
| DET | holds | holds | holds |
| Four claims (Harbor, polar-slice) | green | green | green |

P4's one win was Polar: all three reviewers shipped our `list` / `paginate` / `listAll` against a vendor **model type**. The frozen picker was not retargeted. On the P5 re-run that pair went to 1 ours / 2 both, so the majority did not hold.

Family 2 latest: openai, cloudflare, anthropic, polar, vercel all losses. Family 3: stripe 1 ours / 2 vendor, twilio 3 vendor.

The C6 baseline 0/5 used DigitalOcean. This campaign froze Vercel at P1. Do not treat the lists as the same five names.

## Hypotheses

| Id | Verdict | Why |
| --- | --- | --- |
| H-params | structural yes, ship no | OpenAI param-style cell became named. Polar shares `BenefitGrantsListParams`. Ship votes did not flip. |
| H-tells | structural yes, ship no | `operationId` left the visible doc. Reviewers still called the slice dumped for other reasons. |
| H-examples | structural yes, ship no | Dummy `name_1` examples are gone. Reviewers still name `{ ... }` placeholders versus vendor copy-paste examples. |
| H-idents | refuted | Anthropic is `ack`, not `ackBetaTrue`. Majority still shipped the vendor (a reexport plus errors). Do not keep renaming. |
| H-description | untested | Ranked later. Extra spec prose can also read as dumped. |
| H-order | untested | Reviewers did not name order. |
| H-blank | untested | Reviewers did not name blank-line rhythm. |
| H-overloads | skipped | Not observed on the P1 excerpts. |
| H-return | already ours | Named returns were already the house surface. |
| H-composition | already ours | Property resources were already the house surface. |

## Emitter changes

Shipped:

- Named exported parameter types per method or shared query. No `| unknown` on a field that already has a real union.
- No `operationId:` line in TypeScript or Python method docs. Id stays in IR and MCP search.
- Resource-field examples no longer use dummy `name_1`. Path-param methods omit `@example`.
- Query strings are stripped before path segments are used for naming (`ack?beta=true` becomes `ack`).

Reverted this campaign: none.

Not shipped: copying vendor method names, comments, or example prose. No `APIPromise`. No model in `generate`. Polar and Anthropic pickers were not retargeted. Vercel leftover `accessGroups` was not renamed.

## Picker shortfalls (recorded, not fixed)

- Polar vendor file is a model type, not a client class.
- Anthropic vendor file is a reexport.
- Stripe family-3 vendor file is `AccountLink`; ours is the first alphabetical IR resource (`quotes`).

A ship vote against those vendor files is not a vote against their call surface. The rule stayed frozen so the number stays comparable.

## Honest sentence

A reader can say we measured the thirty-line gap against Stainless and Speakeasy output, closed the dump-tells we could name (inline params, `operationId` comments, dummy examples, query-glued leftover methods), and that those changes did not produce a durable family-2 majority. They cannot say our generated client ships over a commercial generator, or over Stripe or Twilio, on this panel. The one Polar majority was a pager against a type module and did not hold.

Pages: P1 `DIFF.md`, P2 `HYPOTHESES.md`, P4 `p4/`, P5 `p5/`, P6 `p6/`.
