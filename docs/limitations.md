# Limitations

Lockstep is not ready as a company product. The engine is usable on Harbor and on a few public APIs.

## What we miss

Of 70 public SDK incidents, today's harness would catch 43%. 30% are partial. 27% are misses. That is 30 yes, 21 partial, 19 no. The list is public: `apps/web/misses.html` and `experiments/research/taxonomy.md`.

We still miss undocumented paths that never enter the IR, languages we do not execute, webhooks, live third-party streaming, and package clocks we do not run. Reference-server SSE is in. Live OpenAI or Realtime sockets are not. Types-only lies are caught only when `lockstep types` has a published `.d.ts` / `.pyi` and a GET URL. The client is not executed in that mode.

## What the numbers are not

Harbor is a reference environment, not a customer.

Polar is external validation. Official TypeScript matched HTTP on 19/19 reads. That is not a Polar bug and not a customer.

GitHub 2022-11-28 → 2026-03-10 predicted 73 breaking changes. Live observe: 0 gone, 4 spec-ahead. Predicted is not observed.

Harbor code-mode MCP completed 20/20 bakeoff tasks. That is not a paid-LLM session and not a customer.

## Engine limits

- Remote OpenAPI `$ref` URLs are not fetched
- Go is generated only
- Live observe GETs. It does not POST
- Official SDKs need an explicit adapter. `lockstep adapt` drafts one; a human reviews it
- Generated MCP is code mode: `search` plus `execute`. Cap 15. Tool count stays two
- The npm package is private. Install is this repo, or `pnpm pack` plus `pnpm add -D` the tarball. See `docs/install.md`
- `jikanpy` 4.3.2 vs Jikan HTTP is external validation, not a customer sandbox
- Whop official TS/Python vs `GET /users/j` is external validation. Not a customer. The published docs OpenAPI is a plant-store stub
- `includeGenerated` defaults false. Customer audits compare published clients to HTTP
- Live third-party hosts are GET only. POST only against our own reference servers
- `lockstep trust` is GET only. Token from `LOCKSTEP_TOKEN`, never written
- Generated Python targets `python.floor` (default `3.9`). Sync is the default import. The async client uses httpx and is covered by `lockstep check`
- `lockstep check` is four claims vs a reference server. It is not a published-client audit
- M3C is 22/24 on the 24 corpus specs with 30 or fewer operations, 18/23 on the 23 specs with 31 to 100 operations, and 38/51 on every corpus spec over 100 operations. The old 7/10 cell was a sample of the first ten of those 51. After the union-interface fix the same ten are 8/10. Remaining large-band generator misses are named in `experiments/scale/CLASS.md` and `experiments/scale/REPORT.md`. The mid band is still worse than the easy band. Mid-band leftovers stay in `experiments/generation/CLUSTERS.md`. The move from 15/24 and 7/23 was mostly harness and reference-server fixes, not the generated client. A harness bug is worth fixing and counting; it is not evidence about the folder a customer receives
- Generate plus a bounded four-claim check is usable through at least 3334 operations on this machine (cloudflare, 115 s wall, 1.9 GB peak RSS). Stripe peaked at 2.1 GB. No spec in the 51 hit the 15 minute ceiling or exhausted memory. There is no smaller size cutoff. Page: `experiments/scale/MCOST.md`
- Five vendor slices pass those four claims on the reference server. A blind panel still ships the vendor on most pairs. Honest S7 MB is 2/13 on the frozen fifteen-vendor list after dropping Linear and Shopify (no official REST OpenAPI). That is down from 3/13 on the first K14 run. Wins: adyen, resend. Handwritten votes: 1 ours / 30 vendor / 8 unsure. The rubric win is not a ship vote. First run: `experiments/benchmark/k14/REPORT.md`. Rerun: `experiments/benchmark/s7/REPORT.md`
- Parity campaign (family 2 = openai, cloudflare, anthropic, polar, vercel): latest MB2 is 0/5. P4 was 1/5 on Polar against a model type and did not hold. Family 3 (stripe, twilio) is 0/2. Named params and quieter docs did not flip OpenAI or Vercel. Removing `ackBetaTrue` did not flip Anthropic. Those MB numbers used a mismatched picker. Page: `experiments/parity/REPORT.md`
- Compare scorecard: `experiments/compare/SCORECARD.md`. Vendor B, G, and H cells on a spec-derived server are NOT COMPARABLE. B-model is 21/27 after the pager rename and 25/27 before, against 27/27 handwritten. Freshness is not a blanket win. SDK lag varies from zero to over a year. Nine of eighteen opponents have no number. Lockstep has no days number. Comparable walker losses: polar 2/5 vs 3/5, square 2/6 vs 3/6.
- Rival campaign: mapped B-model vs Stainless, Speakeasy, and Fern is 47/48 vs 47/48. Raw 53/54 vs 47/54 counts empty vendor nested keys and is not the comparable total. After a shared-resource picker, MBF is 0/7. Twilio is NOT COMPARABLE. Four-claim proof is present only on Lockstep. Vendor type and error cells stay NOT COMPARABLE. Fern mechanical cells were not in C4. Page: `experiments/rival/SCORECARD.md`
- The kit folder is theirs. Nothing in it calls a Lockstep server. Go is generated only
- `lockstep.lock` freezes names and polished doc comments. Same spec plus same lockfile is identical bytes. Without the lockfile the output is the unpolished deterministic form
- `lockstep polish` may change prose only. It does not rename methods. It is not a ship vote against a vendor SDK. On the declared three specs the completeness instrument moved from 4/4/4 unanswered to 0/1/2. MQ all-four did not move
- Generated kits pass the PKG-01 through PKG-08 auto-checkers on the frozen DX set. MD mean is 98.8 (was 86.9). TypeScript `exports` still points at `./sdk.ts`. There is no build and no dist. After dogfood D6 the generated constructor no longer uses parameter properties, so Node 22 strip-types can import that source file. `pnpm add ./` is still source delivery, not a compiled package. SSE still fails TS-07, PY-03, and PY-05. That is not a claim the kit beats a vendor SDK
- `lockstep upgrade` shows a naming bump and writes it only for accepted units. A frozen unit (unchanged source hash) does not move without `--accept`
- `pnpm --dir <this-repo> lockstep` from another directory does not load Harbor. The CLI uses the caller's `INIT_CWD` when the process cwd is this compiler tree. Relative `--spec` that exists there is read from there. Relative `--out` that does not exist yet is also written there (`adapt`, `propose`, `generate`)
- `lockstep init` keeps an existing `openapi.json` and points `api.spec` at it. It does not write a stub `openapi.yaml` on top
- Python check looks up dotted and hyphenated operation ids (`ProductCatalog.list` → `ProductCatalog_list`, `appCategories-get_collection` → `appCategories_get_collection`)
- Generated Python reads `LOCKSTEP_TOKEN` only when the caller omitted the token argument. An explicit empty string is no token
- This machine has no founder-owned public HTTP API with a checked-in OpenAPI that does not already ship an SDK. Dogfood used a Grain codegen fixture (5 ops) and pay-kit. pay-kit SDKs are payment-gate libraries, not HTTP clients of the playground. `lockstep adapt` does not write a path-or-verb-only map into an adapter. Those stay `low` suggestions. Honest PayKit coverage on the playground spec is 0/5
- The reference server action fallback shapes from the declared success schema. `{ok: true}` is only used when the spec declares no usable success body. Request-body fields are applied only when the schema names them. Diagnosis: `experiments/friction/N02-DIAG.md`
- Generated `ci/lockstep.yml` runs `lockstep inspect`, `lockstep generate`, and `lockstep check`. Install the Lockstep CLI first. It does not run this compiler's `pnpm lockstep` or `pnpm build`
- Live GET on GitHub's published REST description found one confirmed spec-vs-wire lie in a 16-row declared slice: `organization-full.company` and `.email` are `type: string` with no `nullable`, and `GET /orgs/github` returns JSON null. Replay is the committed cache. Page: `experiments/outside/REPORT.md`
- Httpbin MHARD is NOT MEASURED (no authored operationIds). On pagerduty, role agreement is 349/465. Convention agreement is 0/465 by construction: they are verb-first, we are resource-first, and `namesAgree` does not fold word order. That cell is not a quality score. Whether those names are shippable is unanswered. Collision integers no longer leak into public aliases; that is tested on `collision-widgets`, not httpbin. `anything.anything` and `delete_.delete` are playground or keyword-escape artifacts, not that defect. Page: `experiments/outside/REPORT.md`
- A tarball-only Grain install with no token now passes `lockstep check` (FRESH2). FRESH2 is 6 against FRESH 5: the N02 blocker is gone; the extra items are docs and init path, not Claim 1. Blind naming on httpbin is MU3 7/9 on three derived tasks. That is not MU2 47/48
