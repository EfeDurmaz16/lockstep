# Compare scorecard

Date 2026-08-22. One page. Rows are instruments. Columns are opponent families. Every cell links to the run that produced it. A missing run is "not run", not a win.

B-model sits first. The walker is discoverability. The panel is local texture. Vendor task, type, and error cells on a spec-derived reference server are NOT COMPARABLE. The server is derived from the spec. The vendor client targets the live API. A fair vendor comparison is the audit path.

Lockstep regenerate time is not a days number. It is not printed in the freshness column.

## B-model (usability)

Three reviewers (opus, sol, grok). Name the method. No HTTP. Sample: 7 Stripe tasks plus 2 Slack tasks.

| Family | Cell | Evidence |
| --- | --- | --- |
| handwritten-mature | before 25/27 vs 27/27; after 21/27 vs 27/27. Key stayed `list`. The product changed. The number went down. | [B-model](b-model/REPORT.md) |
| commercial-generator | not run | [compare spec](../../docs/compare-spec.md) |
| handwritten-small | not run | [compare spec](../../docs/compare-spec.md) |
| free-generator | not run | [compare spec](../../docs/compare-spec.md) |
| no-sdk | not run | [compare spec](../../docs/compare-spec.md) |
| lockstep | 21/27 after, 25/27 before, against handwritten-mature | [B-model](b-model/REPORT.md) |

## A panel (texture)

Majority ship-ours. Frozen 30+30. S7 was not re-run for families 2-4. Family 1 is the C6 Harbor cell.

| Family | Cell | Evidence |
| --- | --- | --- |
| free-generator | 1/1 | [C6](c6/REPORT.md) |
| commercial-generator | 0/5 | [S7](../benchmark/s7/REPORT.md) |
| handwritten-mature | 0/2 | [S7](../benchmark/s7/REPORT.md) |
| handwritten-small | 2/4 (adyen, resend) | [S7](../benchmark/s7/REPORT.md) |
| no-sdk | not a panel family | [C6](c6/REPORT.md) |
| lockstep | the other side of every pair | [S7](../benchmark/s7/REPORT.md) |

S7 leftover (not C1): square, zendesk, 0/2. Honest S7 MB stays 2/13.

## Instruments

| Id | free-generator | commercial-generator | handwritten-mature | handwritten-small | no-sdk | lockstep |
| --- | --- | --- | --- | --- | --- | --- |
| A | [1/1](c6/REPORT.md) | [0/5](../benchmark/s7/REPORT.md) | [0/2](../benchmark/s7/REPORT.md) | [2/4](../benchmark/s7/REPORT.md) | [n/a](c6/REPORT.md) | [other side](../benchmark/s7/REPORT.md) |
| B | Harbor [7/7 og, 5 guesses](b/REPORT.md). K10 jar failed. | [NOT COMPARABLE](b/REPORT.md) | [NOT COMPARABLE](b/REPORT.md) | [NOT COMPARABLE](b/REPORT.md) | Harbor [7/7](b/REPORT.md). K10 losses [polar 2/5 vs 3/5](b-k10/REPORT.md), [square 2/6 vs 3/6](b-k10/REPORT.md) | Harbor [7/7](b/REPORT.md). K10 [wins stripe 6/7 vs 2/7, cloudflare 3/6 vs 2/6, adyen 4/5 vs 1/5](b-k10/REPORT.md) |
| C | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) |
| D | Harbor og-ts [16/12](mech/REPORT.md), og-py [12/12](mech/REPORT.md). Fact, not a win. | polar [16/16](mech/REPORT.md). openai, anthropic, digitalocean: no matching frozen spec. | stripe [16/16](mech/REPORT.md). slack, twilio, octokit: no matching frozen spec. | adyen [11/12](mech/REPORT.md). Others: no matching frozen spec. | Harbor [12/12](mech/REPORT.md) | Harbor [12/12](mech/REPORT.md) |
| E | [no number](fresh/REPORT.md) | polar 0, openai 378.5, cloudflare 0, anthropic 134, digitalocean [no number](fresh/REPORT.md) | stripe 0, slack 43, twilio [no number](fresh/REPORT.md), octokit [no number](fresh/REPORT.md) | resend 73, clerk 14, plaid [no number](fresh/REPORT.md), adyen 6 | [no number](fresh/REPORT.md) | [no number](fresh/REPORT.md) |
| F | [absent](mech/REPORT.md) | [absent](mech/REPORT.md) | [absent](mech/REPORT.md) | [absent](mech/REPORT.md) | [absent](mech/REPORT.md) | [present](mech/REPORT.md) |
| G | Harbor og-ts extra_field 1, missing_required 1. [og-py skip](mech/REPORT.md) | [NOT COMPARABLE](mech/REPORT.md) | [NOT COMPARABLE](mech/REPORT.md) | [NOT COMPARABLE](mech/REPORT.md) | [no declared types](mech/REPORT.md) | Harbor [types match](mech/REPORT.md) |
| H | Harbor og typed RequiredError on all five. [py not executed](mech/REPORT.md) | [NOT COMPARABLE](mech/REPORT.md) | [NOT COMPARABLE](mech/REPORT.md) | [NOT COMPARABLE](mech/REPORT.md) | [status only](mech/REPORT.md) | Harbor [typed 401/404/409/429/timeout](mech/REPORT.md) |
| I | og-ts 276 KiB, og-py 460 KiB. [one run](mech/REPORT.md) | 14 MiB to 110 MiB. [one run](mech/REPORT.md) | 11 MiB to 27 MiB. [one run](mech/REPORT.md) | 792 KiB to 34 MiB. [one run](mech/REPORT.md) | 8-16 KiB. [one run](mech/REPORT.md) | 144 KiB. [one run](mech/REPORT.md) |
| J | Harbor og [7/7](b/REPORT.md). Full Cloudflare OpenAPI B not run. K10 jar failed. | [NOT COMPARABLE](b-k10/REPORT.md) | [NOT COMPARABLE](b-k10/REPORT.md) | [NOT COMPARABLE](b-k10/REPORT.md) | Harbor [tie 7/7](b/REPORT.md). K10 [polar and square beat lockstep](b-k10/REPORT.md) | Harbor [tie 7/7](b/REPORT.md). K10 cloudflare slice [3/6 vs raw 2/6](b-k10/REPORT.md). Not the 3000-op spec. |
| K | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | 0 until a public kit. [not run](../../docs/compare-spec.md) |
| L | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) | [not run](../../docs/compare-spec.md) |

Evidence paths: [experiments/compare/b-model/REPORT.md](b-model/REPORT.md), [experiments/compare/b/REPORT.md](b/REPORT.md), [experiments/compare/b-k10/REPORT.md](b-k10/REPORT.md), [experiments/compare/c6/REPORT.md](c6/REPORT.md), [experiments/benchmark/s7/REPORT.md](../benchmark/s7/REPORT.md), [experiments/compare/mech/REPORT.md](mech/REPORT.md), [experiments/compare/fresh/REPORT.md](fresh/REPORT.md), [docs/compare-spec.md](../../docs/compare-spec.md), [docs/limitations.md](../../docs/limitations.md).

## Where we win, and why

- Four-claim proof is present only on lockstep. Everyone else is absent. Absence is not a failed grade. [mech](mech/REPORT.md)
- Against OpenAPI Generator on Harbor, the frozen panel ships ours 1/1. [C6](c6/REPORT.md)
- Against two small handwritten clients, the panel ships ours 2/4 (adyen, resend). [S7](../benchmark/s7/REPORT.md)
- On the comparable walker, lockstep finishes more tasks than raw-fetch on stripe 6/7 vs 2/7, cloudflare 3/6 vs 2/6, and adyen 4/5 vs 1/5. [K10](b-k10/REPORT.md)
- Harbor typed errors name status, request id, and retry. Raw returns status only. [mech](mech/REPORT.md)

## Where we lose, and why

- Family 2 panel is 0/5. Stainless and Speakeasy excerpts shipped every time. [S7](../benchmark/s7/REPORT.md)
- Family 3 panel is 0/2. Stripe and Twilio shipped every time. [S7](../benchmark/s7/REPORT.md)
- B-model after the pager rename is 21/27 vs 27/27. Before it was 25/27. The change had one justification and the metric killed it. [B-model](b-model/REPORT.md)
- Comparable walker losses: polar 2/5 vs 3/5, square 2/6 vs 3/6. [K10](b-k10/REPORT.md)
- Freshness is not a blanket win. Stripe, Polar, and Cloudflare already ship same-day. Nine of eighteen opponents have no number. [fresh](fresh/REPORT.md)
- C, K, and L were not run. We expected to lose C, K, and L.

## Fixable versus structural

- Fixable: the family 2 texture gap. Those opponents are generated too. That is the parity campaign.
- Structural: vendor HTTP versus a spec-derived server (NOT COMPARABLE). Ecosystem we do not have. Method names that move when the naming policy moves.
- Refuted: renaming `listAll` to `paginate`. 25/27 became 21/27. Do not chase a third name.

## Supported sentence

Lockstep is the only kit on this card that can run the four claims. The frozen panel prefers OpenAPI Generator output on Harbor and prefers Stainless, Speakeasy, Stripe, and Twilio output on every pair it scored against them. Three models name the right method on 21 of 27 Stripe and Slack tasks against our client and on 27 of 27 against the handwritten clients. Vendor task, type, and error cells on a spec-derived server are NOT COMPARABLE.
