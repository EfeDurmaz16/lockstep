# Evidence log

| Date | Claim | Evidence | Confidence | Decision |
|---|---|---|---|---|
| 2026-08-20 | Stainless closed new signups | docs/research/competitors.md | high | Do not sell against a live Stainless cloud |
| 2026-08-20 | Speakeasy is the generator to watch | competitors.md, official pricing page is quote-heavy | high | Do not compete on codegen breadth |
| 2026-08-20 | Cross-language behavioral conformance is the gap | Portman/Dredd/Schemathesis test HTTP vs spec, not clients vs each other | high | Harness is the product |
| 2026-08-20 | MCP dies above ~30-40 tools | Speakeasy + Anthropic citations in mcp-ergonomics.md | high | Cap tools, group by job |
| 2026-08-20 | Keep the name Lockstep | positioning.md | medium | Rename only for trademark |
| 2026-08-20 | Kit $22k / $42k, retainer $6-8k | pricing.md analogues | medium | Sell studio first |
| 2026-08-20 | 250+ real API companies exist | docs/gtm/prospects-250.md + seed | medium on fit scores | Start with Attio, Calendly, Buttondown |
| 2026-08-20 | Widget email lie is detectable | test/conformance.test.ts | high | Demo is real, not a screenshot |
| 2026-08-20 | 54 public specs fetched | experiments/corpus/summary-run-1.json | high | Corpus is real |
| 2026-08-20 | TS compile 55.6% → 90.7% after sanitize | summary-run-1.json vs summary-run-2.json | high | Identifier hygiene is the first loop |
| 2026-08-20 | 8/10 client mutations detected | experiments/drift/report.json | high | Content-Type on GET is a miss |
| 2026-08-20 | JSONPlaceholder live conformant | experiments/live/report.json | high | First third-party HTTP proof |
| 2026-08-20 | Current harness misses most wild drift | experiments/research/wild-drift.md | high | Do not overclaim |
| 2026-08-20 | 70 wild incidents, 14% detect today | experiments/research/taxonomy.md | high | Highest leverage is published-client execution |
| 2026-08-20 | No public killer case without an account | experiments/research/case-studies.md | high | Do not invent a Stripe catch |
| 2026-08-20 | Harbor published Python lies are detectable | test/harbor.test.ts | high | 4 findings then 0 after fix |
| 2026-08-20 | Scenario language + traces + severity exist | src/scenario.ts, src/normalize.ts | high | Audit command writes the folder |
| 2026-08-20 | Harbor v1→v2 impact is 3 breaking 2 safe | test/impact.test.ts, demo-evolve | high | Change impact is a real command |
| 2026-08-20 | A+C+F is the strongest thesis combo | docs/product-theses/ | medium | Commercial wedge remains the $5k audit |
| 2026-08-20 | Polar public spec parses | 186 ops, 27 resources, 1010 schemas | high | analyze works on a real 3.1 spec |
| 2026-08-20 | 30 more wild incidents, none overlapping 70 | experiments/research/incidents.json wd-071..100 | high | Headline stays 14% / 54% on the unfiltered 70. Pass 3 Yes rows are generator throws |
| 2026-08-20 | Polar propose 20 covers auth, lifecycle, page | experiments/propose/REPORT.md | high | Not 20 lists |
| 2026-08-20 | lockstep check PASS on Harbor and Polar slice | test/check.test.ts | high | Reference server is real HTTP |
| 2026-08-20 | Naive propose is list-starved on large APIs | Polar 20/20 lists before quotas | high | Diversify by reason |
