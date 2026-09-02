# Experiment index

| Folder | Hypothesis | Result | Action |
| --- | --- | --- | --- |
| `gap.md` | The old report over-claimed | Verified: 8 tests, one Widget lie, 3 parsed specs | Build a corpus |
| `corpus/` | Random public OpenAPI compiles | Run 1 TS 55.6%. Run 2 TS 90.7% | Sanitize IDs by default |
| `corpus/segments.md` | Not all specs are equal | Commercial slice named. Mailchimp still 0 ops | Weight Attio/Column/Polar over Petstore |
| `drift/` | Client mutations are visible | 8/10 detected, 0 false positives | Ignore unused Content-Type on GET |
| `live/` | Generated clients hit public HTTP | JSONPlaceholder conformant. httpbin header echo | Fix URL join. Don’t byte-compare headers |
| `research/wild-drift.md` | Harness would catch real incidents | 16 cases: 1/3/12 | Expanded |
| `research/wild-drift-expanded.md` | 50+ more incidents exist | 100 rows. Headline is 70 / 43% / 27% after depth | Test published clients, not our IR twins |
| `research/taxonomy.md` | A score can be honest | Schema 36%. Auth/error empty on purpose | Do not inflate |
| `research/case-studies.md` | A public killer case exists | None under no-account + buyer-value | Harbor is the demo. Do not fake a logo |
| `research/sandboxes.md` | Public sandboxes are usable | Stripe/PayPal/Adyen need signup | Do not create accounts |
| `research/kill-thesis.md` | Lockstep should not exist | Still strong. Harbor is the rebuttal increment | Sell audit until a foreign sandbox is green |
| `prospects/` | Top 10 have OpenAPI we can run | 9/12 had a 200 spec | Personalize only where a spec exists |
| `audits/` | A $5k report can be real | Harbor live + 10 static company notes | 8/10 company audits found nothing live |
| `agents/` | CLI/MCP/skills help agents | Discoverability 20/20. Code-mode MCP session 20/20 | Tool count stays search+execute |
| `website/` | Evidence can replace decoration | Landing page leads with the Harbor fail | Keep 43% / 27% visible |
| `sales/` | Ten researched targets beat spray | Polar first. Four drafts. No email sent | Send Polar when a human sends it |
| `product-theses/` | One category is premature | Integrated Understand → Generate → Verify → Evolve | Do not split into competing products |
| Harbor v2 | Spec diff can name surfaces | 3 breaking, 2 safe. country + cancelled observed on v2 reference API | `diff` predicted. `diff --observe` executed |
| `propose/` | Coverage beats list quotas | Polar 20: auth+lifecycle+page, not 20 lists | Greedy atoms. Auth/pagination first |
| `serve` | IR can host a reference API | Harbor + Polar slice check PASS | `lockstep check` / `lockstep serve` |
| `adapter` | Official SDKs are namespaced | kwargs `customers.get({ id })` works in harness | `callStyle: kwargs`. No Polar token used |
| `regen` | v2 should change generated methods | Harbor adds `listShipments` / `listAllShipments` | `lockstep regenerate` |
| Polar live | Real Polar + official TS | 19/19 HTTP 2xx. 19/19 official TS matched. Generated Python needed a User-Agent | `polar-read` / `polar-compare` |
| Polar Python 1.0.0a17 | Preview Python drops Organization fields | 17/19 empty lists matched. Org extras are undocumented on OpenAPI 2026-04. TS keeps them | `polar-compare --python`. Not an SDK bug |
| PokeAPI live | No-auth published wrapper | 3/3 official and 3/3 generated matched HTTP | `experiments/pokeapi/REPORT.md` |
| OFF live | No-auth official Python | Official vs raw HTTP: envelope unwrap on product get; `text_search` hits `/cgi/search.pl` not `/api/v2/search`. Generated matched HTTP | `experiments/openfoodfacts/REPORT.md` |
| Clerk evolve | Dated files actually differ | Predicted 39 breaking, `VerifySession` removed, commerce→billing | `experiments/evolve/clerk-bapi.md` |
| Cloudflare #2718 | path_template encodes `/` | Reproduced offline on 5.6.0. Generator no longer encodes `/` in path params | `experiments/incidents/cloudflare-path-template.md` |
| Intercom evolve | 2.14 → 2.16 actually differs | Predicted 31 breaking, 81 added, 0 removed | `experiments/evolve/intercom-2.14-2.16.md` |
| CoinGecko demo | No-key HTTP works | Official SDKs need a demo key. Generated ping + simple price matched HTTP 200 | `experiments/coingecko/REPORT.md` |
| Wire path encoding | Body compare misses `%2F` vs `/` | Compare now fails on Cloudflare-class encoding. Headline 70 unchanged | `experiments/incidents/wire-path-encoding.md` |
| Adyen Checkout 70→71 | Dated files actually differ | Predicted 32 breaking, same 28 ops, DonationPaymentRequest 75→43 fields | `experiments/evolve/adyen-checkout-70-71.md` |
| DigitalOcean refs | Root YAML is a `$ref` tree | Thin 4 resources / `any`. Bundled 55 resources and real query/schemas | `experiments/digitalocean/REPORT.md` |
| GitHub Octokit | Official REST vs public HTTP | 2/2 matched, wire URL matched, 0 findings | `experiments/github/REPORT.md` |
| Twilio async JSON | Async client form-encodes JSON | Offline on 9.11.0: sync uses `json=`, async always `data=`. Live 400 needs SID | `experiments/incidents/twilio-async-json.md` |
| GitHub dated pair | 2022-11-28 vs 2026-03-10 | Predicted 73 breaking. Live observe: 0 gone, 4 spec-ahead including `rate` | `experiments/evolve/github-2022-11-28-2026-03-10.md` |
| Live observe | `--observe --base-url` scores response field removals | GitHub: 4 spec-ahead. GitLab events: 1 gone (`note.attachment`). Scenarios fill path params | `src/impact.ts` |
| GitLab v17→v18 | OAS2 dated pair | Predicted 100 breaking (99 removed ops). Live observe confirmed `note.attachment` gone | `experiments/evolve/gitlab-v17-v18.md` |
| Discourse 2026-07-23→07-29 | Same 93 ops, getSite field drop | Predicted 4 breaking. Live observe 3 gone / 0 spec-ahead on meta.discourse.org | `experiments/evolve/discourse-2026-07-23-2026-07-29.md` |
| PokeAPI evolution rename | region_id/base_form_id → region/base_form | Predicted 4 breaking. Live observe 2 gone. Regen missed until type depth 8 / 48 props | `experiments/evolve/pokeapi-evolution-chain.md` |
| stripe-python serialize | Nested APIResource omitted | Offline 15.5.1: object assign `{}`, string assign kept, empty save skips POST. `requests` now on the wire | `experiments/incidents/stripe-serialize-nested.md` |
| Product yaml + honest evolve | Stranger can run the loop from lockstep.yaml | `pnpm lockstep inspect/generate/check/diff`. Predicted exits 0. Live observe exits 1 only on gone | `src/project.ts`, `docs/config.md` |
| Generated TS types | request() was `any`; namespaces undeclared | `request<T>`, typed `listAll`, declared resource fields, unquoted interface keys | `src/generate.ts` |
| Tarball install | Stranger needs the repo internals | Clean dir: pack, add, init, generate, check, demo-harbor. Fixtures from packageRoot | `docs/install.md` |
| Jikan published path | No-token request miss beyond OFF | `jikanpy` 4.3.2 hits `/v3/anime/1` (410). Live HTTP is `/v4/anime/1` (200). Compare names the path | `examples/jikan`, `experiments/jikan/REPORT.md` |
| Whop public GET | Official TS + Python vs HTTP | Pinned `Api-Version-Date: 2026-07-20`: 0 findings. Omit the header: `total_usd` missing on both SDKs. Docs OpenAPI is a plant stub. Hosted spec is 389 ops | `examples/whop`, `experiments/whop/REPORT.md` |
| `docs/why-these-decisions.md` | Why audit is the door and generate is not the product | Written from the 0.4 lab, kill thesis, and missing foreign sandbox | Do not sell the kit sentence until a live suite exists |
| `adapt/` | Official SDKs can be drafted from path+verb | Polar TS/Python routes and Jikan `getAnime` regenerate from `registry.json` | Review drafts. Do not install into the project |
| `patrol/` | Dated GET loop is the evidence machine | Two dated runs and a new-vs-known diff | Lab command. GET only. Redact tokens |
| `ci/` | Leftover audit workflow is real | Harbor lie exit 1, fix exit 0 | `docs/ci.md` links the logs. Not a foreign API |
| `demo/` | Screen-shareable Harbor before/after | `lockstep audit --demo` writes the HTML from a live run | Numbers are that run. Harbor is not a customer |
| OpenRouter auth class | Same declared management-key rule should have one live outcome | 12 refusals, `/credits` returned schema-valid zero billing data; old trust reported 0 | `experiments/openrouter/trust-auth-class-2026-08-31.md` |

## Final question

Would we pay $22k? Not yet. We would pay $5k for the Harbor-shaped audit folder on our API.
