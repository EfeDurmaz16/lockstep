# Experiment index

| Folder | Hypothesis | Result | Action |
| --- | --- | --- | --- |
| `gap.md` | The old report over-claimed | Verified: 8 tests, one Widget lie, 3 parsed specs | Build a corpus |
| `corpus/` | Random public OpenAPI compiles | Run 1 TS 55.6%. Run 2 TS 90.7% | Sanitize IDs by default |
| `drift/` | Client mutations are visible | 8/10 detected, 0 false positives | Ignore unused Content-Type on GET |
| `live/` | Generated clients hit public HTTP | JSONPlaceholder conformant. httpbin header echo | Fix URL join. Don’t byte-compare headers |
| `research/wild-drift.md` | Harness would catch real incidents | Yes 1, partial 3, no 12 | Do not sell “we catch Stripe drift” |
| `research/kill-thesis.md` | Lockstep should not exist | Strong case. Weak rebuttal | Sell audit until a sandbox is green |
| `prospects/` | Top 10 have OpenAPI we can run | 9/12 had a 200 spec. Calendly, Linear, Teller did not | Personalize only where a spec exists |
| `audits/` | A $5k report can be real | 10 reports from campaign output | This is the sellable artifact today |
| `website/` | Evidence can replace decoration | Landing page uses measured numbers only | Keep updating from the next run |

## Final question

Would we pay $22k? Not yet. We would pay $5k for the audit folder.
