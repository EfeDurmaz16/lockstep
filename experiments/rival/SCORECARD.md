# Rival scorecard

Date 2026-08-22. One page. Rows are axes. Columns are Lockstep, Speakeasy, Stainless, Fern, and the free generator. Every cell links to the file that produced it.

Losses are as loud as wins. Vendor type and error cells on a spec-derived server stay NOT COMPARABLE. D is a fact, not a win. The raw B-model total is not the comparable total.

## Axes

| Axis | Lockstep | Speakeasy | Stainless | Fern | Free generator | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| MU2 B-model mapped | 47/48 | polar 15/15 | cloudflare 15/15 | elevenlabs 17/18 | not run | [R2](b-model/REPORT.md) |
| MU2 B-model raw | 53/54 (includes empty vendor nested) | polar 15/15 | cloudflare 15/18 | elevenlabs 17/21 | not run | [R2](b-model/REPORT.md) |
| Handwritten B-model | 21/27 after pager rename | n/a | n/a | n/a | n/a | [C7 B](../compare/b-model/REPORT.md) |
| MBF shared-resource panel | 0/7 | polar loss (2 both / 1 vendor) | openai, cloudflare, anthropic all 3-0 vendor | elevenlabs 3-0 vendor | Harbor vs og-ts 1/1 on C6 | [R4](final-panel/REPORT.md), [C6](../compare/c6/REPORT.md) |
| Earlier MB (mismatched picker) | 2/13 S7; MB2 0/5; MB3 0/2 | in the 0/5 | in the 0/5 | not in those panels | 1/1 Harbor | [parity](../parity/REPORT.md), [S7](../benchmark/s7/REPORT.md) |
| D coverage | Harbor 12/12 | polar 16/16 | cloudflare 16/16; openai and anthropic no frozen spec | missing from C4 | Harbor og-ts 16 methods / 12 ops | [MECH2](MECH2.md) |
| F four claims | present | absent | absent | missing from C4 | absent | [MECH2](MECH2.md) |
| G type truth | Harbor types match | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | extra_field 1, missing_required 1 | [MECH2](MECH2.md) |
| H 401/404/409/429/timeout | typed named errors | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | typed RequiredError | [MECH2](MECH2.md) |
| I weight KiB | 144 | polar 50864 | cloudflare 110168; openai 21120; anthropic 14488 | missing from C4 | 276 | [MECH2](MECH2.md) |
| E freshness median days | no number (Harbor generate 11ms) | polar 0 | cloudflare 0; openai 378.5; anthropic 134 | missing from C4 | no number | [MECH2](MECH2.md) |

Vercel Speakeasy is on the roster and has no C4 mechanical row. Twilio family-3 MBF is NOT COMPARABLE (IR names do not meet vendor stems).

## Wins, and by how much

- Four-claim proof is present only on Lockstep. Speakeasy, Stainless, and the free generator are absent. Fern was not in C4. [MECH2](MECH2.md)
- Install weight of the generated Harbor kit is 144 KiB against Speakeasy 50864, Stainless 14-110 MiB, and openapi-ts 276. Those are different artifacts: a generated folder versus a published install. [MECH2](MECH2.md)
- Against OpenAPI Generator on Harbor, the frozen C6 panel ships ours 1/1. That is one pair, not this campaign's MBF. [C6](../compare/c6/REPORT.md)

Mapped B-model is a tie, not a win: 47/48 vs 47/48. [R2](b-model/REPORT.md)

## Losses, and by how much

- MBF is **0/7**. After the shared-resource picker, reviewers still shipped the other side on openai, cloudflare, anthropic, vercel, elevenlabs, and stripe (3-0 each). Polar was 2 both / 1 vendor. [R4](final-panel/REPORT.md)
- Handwritten B-model is 21/27 vs 27/27 after the pager rename. [C7 B](../compare/b-model/REPORT.md)
- One mapped Lockstep miss remains: opus named `paginate` instead of `list` on Fern cursor. Same class as Stripe and Slack. [R2](b-model/REPORT.md)
- Earlier MB numbers (2/13, 0/5, 0/2) used a mismatched picker. They stay in the record as that measurement. [R4](final-panel/REPORT.md)
- Vendor G and H on a spec-derived server are NOT COMPARABLE. [MECH2](MECH2.md)
- Fern and Vercel mechanical cells are missing from C4. [MECH2](MECH2.md)

## Fixable versus structural

| Item | Kind | Size | Note |
| --- | --- | --- | --- |
| Flip the cursor key to `paginate` | refuted | n/a | 25/27 became 21/27. One Fern miss is the same class. Do not flip. |
| Third pager name | structural | large | Two measured attempts already used. |
| Thirty-line texture vs generators | structural | large | Four campaigns. Panel is closed after R4. |
| Binary / `unknown` returns (Fern audio-isolation) | maybe fixable | medium | Reviewers named `Promise<unknown>` vs a typed stream. Cannot re-score the closed panel. |
| Twilio IR names (`api20100401account`) | structural | large | Empty intersection. NOT COMPARABLE until the shape pass changes. |
| Vendor G/H vs live API | structural | n/a | Spec-derived server. Fair path is audit, not this column. |
| Fern C4 mechanical cells | missing data | medium | Add only if a later campaign runs C4 on ElevenLabs. Not a product fix. |
| Weight vs published installs | structural | n/a | Different artifacts. |

## Supported sentence

On mapped naming, Lockstep tied Stainless, Speakeasy, and Fern 47/48. The four-claim bundle is present only on Lockstep. After a shared-resource picker, the blind panel still ships the other client 0/7. We lose to handwritten naming 21/27 vs 27/27. Those four sentences are the cells. They are not a claim that we beat a commercial generator on taste, or that we beat Stripe.

Pages: [R1](PROVENANCE.md), [R2](b-model/REPORT.md), [R3](MECH2.md), [R4](final-panel/REPORT.md), [C7](../compare/SCORECARD.md).
