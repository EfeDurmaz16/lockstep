# Lockstep competitor research

**Written:** 20 August 2026  
**Scope:** Lockstep as a DX studio for *existing* HTTP APIs: SDK + CLI + MCP + a cross-language behavioral conformance harness, including PR repair when the harness fails.  
**Method:** Official product and pricing pages fetched on 20 August 2026, plus dated GitHub, Hacker News, and secondary captures. GitHub star and issue counts are from the GitHub API on 20 August 2026.  
**No invented metrics.** If a number is not on a cited page, it is not stated as fact.

## How to read this

**Confidence**

| Level | Meaning |
| --- | --- |
| High | Official page or repo API, fetched or queried 20 August 2026 |
| Medium | Official docs or a primary announcement, or a third-party capture with a verification date |
| Low | Competitor comparison, aggregator, or a page that disagrees with another source |

**Pricing rule.** Cite the URL and the date. If official HTML does not show a number, say so. Do not average conflicting third-party numbers.

**Overlap rule.** Compare each product to Lockstep's four surfaces: generated clients, CLI, MCP, and *cross-language behavioral conformance plus PR repair*. Most tools cover one or two surfaces. Almost none cover the last one.

---

## Market map

Four jobs. Most vendors do one well.

| Job | Who sells it | Lockstep overlap |
| --- | --- | --- |
| Generate idiomatic SDKs and publish them | Speakeasy, Fern, liblab/Postman, APIMatic, Scalar SDKs, Hey API, OpenAPI Generator, Kiota | High on codegen. Low on proving those clients behave the same. |
| Host docs / portals / API explorers | Mintlify, Scalar, ReadMe, Redocly, Stoplight, Fern Docs, Postman | Low. Docs taste is not the product. |
| Test the HTTP contract | Portman, Pact/PactFlow, Dredd, Schemathesis, Optic (archived), Speakeasy Arazzo tests | Medium on "does the API match the spec." Low on "do all language clients behave the same, then repair." |
| Turn an API into agent tools | Speakeasy Gram, Mintlify/ReadMe/Redocly/Scalar MCP, liblab MCP | Medium on MCP generation. Low on hosted control-plane / docs-search MCP. |

The hole after 18 May 2026: Stainless is gone for new customers. Forks exist. None are a full Stainless replacement.

---

## 1. Speakeasy

**What they sell.** OpenAPI-native generation of type-safe SDKs, Terraform providers, MCP servers, CLIs, and contract tests. CLI-first (`speakeasy quickstart`, `speakeasy run`). Studio uses OpenAPI Overlays so the source spec stays intact. GitHub: [speakeasy-api/speakeasy](https://github.com/speakeasy-api/speakeasy). Docs: [Generate SDKs from OpenAPI](https://www.speakeasy.com/docs/sdks/create-client-sdks).

Official docs say new accounts get a 14-day Business trial, then fall back to free. No credit card required. ([create-client-sdks](https://www.speakeasy.com/docs/sdks/create-client-sdks), fetched 20 August 2026)

**Contract testing (beta).** Arazzo-powered tests for TypeScript, Python, Go, Java, Ruby, and C#. Success paths only (2XX). Error assertions are "on the roadmap." Requires an Enterprise account plus an SDK-contract add-on. Default path is a generated mock server, not a live API. ([SDK Contract Testing](https://www.speakeasy.com/docs/sdks/sdk-contract-testing), fetched 20 August 2026)

**Gram / MCP.** Speakeasy also sells Gram as an MCP cloud and, on the current marketing site, an "AI control plane" (catalog, identity, policy, audit). Product page: [getgram.ai](https://getgram.ai/). Docs: [Why Gram](https://www.speakeasy.com/docs/mcp/why-gram). The public [pricing page](https://www.speakeasy.com/pricing) on 20 August 2026 shows only **AI control plane / Enterprise / tailored**. It does not publish an SDK table.

**Pricing (public, dated)**

| Claim | Source | Confidence |
| --- | --- | --- |
| Free tier: one SDK, up to **50 API methods** | Official docs, 20 August 2026: [create-client-sdks](https://www.speakeasy.com/docs/sdks/create-client-sdks) | High for the method cap |
| Business ~**$720/month** per language, ~**$600/month** annual | Community capture verified 16 August 2026: [latest.sh Speakeasy pricing](https://latest.sh/tool/speakeasy/pricing.md). Same $720 / $600 figures on [APIs.io](https://apis.io/plans/speakeasy/speakeasy-plans-pricing/) | Medium. Not on the official pricing page on 20 August 2026 |
| Free tier **250 operations / 1 language** | Same latest.sh and APIs.io captures | Low-medium. **Conflicts** with official "50 API methods" docs. Do not treat 250 as official. |
| Official `/pricing` is Enterprise MCP / control plane, quote-only | [speakeasy.com/pricing](https://www.speakeasy.com/pricing), 20 August 2026 | High |
| Gram Free: 1 server, 1,000 tool calls/month. Pro: **$29/month**, 3 servers, 5,000 calls | Speakeasy's own blog [Choosing an MCP gateway](https://www.speakeasy.com/blog/choosing-an-mcp-gateway) | Medium. May be older than the current control-plane page |

**Overlap with Lockstep.** High on SDK + CLI + MCP generation. Speakeasy is the closest commercial bundle.

**What they cannot do**

- Cross-language *behavioral* conformance: tests are generated per SDK, success-only, often against a mock. There is no published matrix that says "Python, Go, and TypeScript clients all retry, paginate, and error the same way against the live API."
- PR repair of the *existing HTTP API*. Speakeasy opens generation/release PRs for SDKs. It does not diagnose a live-API mismatch and patch the server.
- Contract tests are Enterprise + add-on + beta. Not the default product.

**Customer signal**

- Love: Speakeasy is the default "managed Stainless replacement" in WorkOS's post-acquisition guide. ([Stainless alternatives](https://workos.com/blog/stainless-alternatives))
- Hate / caution: on the 2024 Stainless HN thread, an evaluator said Speakeasy "moves at a fast pace" and that rapid updates can be disruptive; they also disliked Speakeasy-branded class names (Speakeasy later said they removed that). ([HN 40146505](https://news.ycombinator.com/item?id=40146505), 24 April 2024)
- Official docs still send readers to `/pricing` for tier details, but that page no longer lists SDK prices. Buyers will hit a sales call. Confidence: high that the public SDK price table is gone as of 20 August 2026.

---

## 2. Fern (Postman)

**What they sell.** Docs sites plus production SDKs from OpenAPI, AsyncAPI, OpenRPC, gRPC, or a Fern Definition. Nine SDK languages: TypeScript, Python, Go, Java, Ruby, C#, PHP, Swift, Rust. Custom code survives regeneration. Auto-publish to package registries. Each SDK ships unit tests, mock-server tests, and integration tests. ([Fern SDKs](https://buildwithfern.com/sdks), fetched 20 August 2026)

**Acquisition.** Postman acquired Fern on **8 January 2026**. Fern says the product, brand, and roadmap stay independent. Customers named in the Postman post: Square, Auth0, Adobe, Twilio, ElevenLabs. Fern: ~25 people, "more than 200 customers" (company claim, not independently verified). ([Postman blog](https://blog.postman.com/postman-acquires-fern/), [Business Wire 8 January 2026](https://www.businesswire.com/news/home/20260107174767/en/Postman-Acquires-Fern-to-Help-Businesses-Deliver-World-Class-Developer-Experiences), [Fern post](https://buildwithfern.com/post/postman-acquires-fern))

**Pricing (public, 20 August 2026)**  
Official page: [buildwithfern.com/pricing](https://buildwithfern.com/pricing)

| Plan | Price | What is public |
| --- | --- | --- |
| Hobby | **$0/month** | 2 members, 250 AI credits, custom domain, guides, API refs, explorer |
| Team | **$150/month** (25% off annual) | 5 members, 1,000 AI credits, version/product switching, PDF |
| Enterprise | Custom | SSO, RBAC, self-hosting, translations, dedicated Slack/Teams |

The published table is **docs-shaped**. MCP server is listed under AI features (Enterprise column says Custom). SDK dollar prices are not on that page.

Scalar's Fern comparison (July 2026) says Fern's free SDK tier caps at **50 endpoints** and that production SDK features are "per SDK, billed annually," contact sales. That is a competitor page. Confidence: **low** for the 50-endpoint and per-SDK claims until Fern publishes them. ([scalar.com/resources/compare/fern](https://scalar.com/resources/compare/fern))

Older SaaS directories still list $250 / $600 per month SDK SKUs (SaaSworthy "last updated 03/10/2025"). Treat as stale.

**Overlap with Lockstep.** High on multi-language SDKs and "tests by default." Medium on MCP (docs/AI feature, not a conformance product). Low on CLI-as-product.

**What they cannot do**

- Fern's tests are per generated SDK (unit / mock / integration). That is not a single harness that compares language clients to each other.
- No published PR-repair loop for the live HTTP API.
- SDK price is sales-led. Postman ownership is a multi-year platform risk even if Fern says "no changes."

**Customer signal**

- Love: Square CTO Gil Feig, quoted on Fern's SDK page: customers "constantly complained" about OpenAPI Generator; they "migrated rapidly" after Fern. Vendor-hosted quote. Confidence: medium (primary page, not independent).
- Caution: 2024 HN evaluator liked Fern's open-source generators but called the Fern Definition "another layer to navigate." ([HN 40146505](https://news.ycombinator.com/item?id=40146505))
- Post-acquisition: Fern and Postman both say the product stays. Independent buyers still ask how Fern pricing and roadmap relate to Postman. ([Scalar compare, July 2026](https://scalar.com/resources/compare/fern))

---

## 3. Stainless (Anthropic, closed to new signups)

**What they sold.** Idiomatic SDKs, CLIs, docs, and MCP servers from OpenAPI plus `stainless.yml`. Custom code in the generated repo survived regen. GitHub Action summarized SDK diffs on the API PR. Customers included OpenAI, Google, Cloudflare, and Anthropic itself. Founded 2022 by Alex Rattray.

**Acquisition and shutdown.** Anthropic announced the acquisition on **18 May 2026**. Stainless: "winding down all hosted Stainless products, including our SDK generator. Starting today, new signups, projects, and SDKs will not be available." Customers own generated SDKs and can modify them. Transition: `app.stainless.com/transition`. ([Anthropic](https://www.anthropic.com/news/anthropic-acquires-stainless), [Stainless blog](https://www.stainless.com/blog/stainless-is-joining-anthropic/), [TechCrunch 18 May 2026](https://techcrunch.com/2026/05/18/anthropic-has-acquired-the-dev-tools-startup-used-by-openai-google-and-cloudflare/))

Terms were not disclosed. TechCrunch cited The Information at "more than $300 million." Confidence: medium for the rumor, high that terms were not official.

Stainless staff on HN said a local/CI path (`stlc`) is source-available for **eligible existing customers**, not a public product. ([HN 48183085](https://news.ycombinator.com/item?id=48183085))

**Historical pricing (no longer sold)**

| Claim | Source | Confidence |
| --- | --- | --- |
| Free: up to 5 generators, 25 endpoints, 100 preview builds/month | [latest.sh Stainless](https://latest.sh/tool/stainless), verified 26 July 2026 | Medium, historical |
| Starter **$79/month**, Pro **$499/month** | Same latest.sh capture | Medium, historical |
| Paid **$99–$500 per SDK per month** | Fern blog [Stainless Pricing & Alternatives (January 2026)](https://buildwithfern.com/post/stainless-pricing-alternatives) | Low (competitor post, different numbers) |

Do not treat any of these as current prices. New signups are closed.

**Overlap with Lockstep.** This *was* the quality bar for SDK + CLI + MCP from an existing OpenAPI spec. The shutdown is the market event Lockstep is walking into.

**What they cannot do (now)**

- Accept new customers.
- Keep hosted regen/publish for new projects.
- They never sold a public cross-language behavioral harness or API-side PR repair. Quality was "the generator is good," not "we prove all clients against the live API and patch the server."

**Customer signal**

- Love (2024): Mux engineer on HN said they spent too long fighting OpenAPI Generator across 6 SDKs. ([HN 40147492](https://news.ycombinator.com/item?id=40147492)). Brandur (ex-Stripe API bindings): handwritten multi-language SDKs were "onerous." ([HN 40147718](https://news.ycombinator.com/item?id=40147718))
- Hate / fear (2026): HN thread on the acquisition, **531 points, 382 comments**. Top themes: acquihire, "we bought OpenAI's front door and EOLed it," existing customers need a local generator, OpenAI/Google/Cloudflare now depend on a competitor. ([HN 48182281](https://news.ycombinator.com/item?id=48182281), [HN 48182993](https://news.ycombinator.com/item?id=48182993))
- WorkOS (2026): "You don't want [SDK generation] controlled by a vendor whose incentives may no longer align with yours, let alone a competitor." ([workos.com/blog/stainless-alternatives](https://workos.com/blog/stainless-alternatives))

---

## 4. OpenAPI Generator

**What they sell.** Free, Apache-2.0 codegen: client SDKs, server stubs, docs, config. 50+ language targets. The default "we generate from OpenAPI" tool.  
Repo: [OpenAPITools/openapi-generator](https://github.com/OpenAPITools/openapi-generator)  
**26,682 stars. 5,716 open issues.** Not archived. (GitHub API, 20 August 2026)

**Pricing.** Free. You pay engineering time.

**Overlap with Lockstep.** High on "emit a client from a spec." Zero on MCP product, CLI product, or a maintained conformance studio.

**What they cannot do**

- Idiomatic, consistent clients across languages. Templates are community-owned and uneven. Pagination, retries, and OAuth are not batteries-included in most targets.
- Cross-language behavioral conformance. There is no shared harness.
- PR repair. Failures land as GitHub issues against templates.
- A 5,716-issue backlog is a maintenance tax, not a metric of quality. Speakeasy's own comparison (early 2025) cited 4,500+ open issues. The count is higher now. ([Speakeasy comparison](https://www.speakeasy.com/blog/comparison-sdk-generators-openapi))

**Customer signal**

- Love: unmatched language breadth; no license; forkable. Brandur: "pretty good luck" at a later job, but "afraid" of pure-OSS sustainability. ([HN 40147718](https://news.ycombinator.com/item?id=40147718))
- Hate: Mux on HN, "fighting with openapi-generator" across 6 SDKs needed a dedicated owner. ([HN 40147492](https://news.ycombinator.com/item?id=40147492)). Square via Fern: "customers constantly complained." Vendor quote. Open issues still show per-language template bugs (PHP, Spring, Java) opened in August 2026, e.g. [#24737](https://github.com/OpenAPITools/openapi-generator/issues/24737), [#24733](https://github.com/OpenAPITools/openapi-generator/issues/24733).
- WorkOS (2026): "functional but rarely idiomatic." ([Stainless alternatives](https://workos.com/blog/stainless-alternatives))

---

## 5. Kiota (Microsoft)

**What they sell.** OSS CLI that generates a fluent, strongly typed client from any OpenAPI description. Goal: one client style for many APIs, not a new SDK per vendor. Languages: C#, Go, Java, PHP, Python, Ruby, TypeScript. Can generate a *subset* of operations. Built on Microsoft.OpenAPI.NET.  
Docs: [Welcome to Kiota](https://learn.microsoft.com/en-us/openapi/kiota/overview) (page updated 9 July 2025).  
Repo: [microsoft/kiota](https://github.com/microsoft/kiota)  
**3,806 stars. 218 open issues.** (GitHub API, 20 August 2026)

**Pricing.** Free.

**Overlap with Lockstep.** Medium on multi-language clients from an existing spec. Low on CLI-as-API-product, MCP, and conformance.

**What they cannot do**

- Language-idiomatic SDKs. Fern (competitor) says Kiota "enforces Kiota’s own architectural patterns." ([Fern OSS vs closed, 2025](https://buildwithfern.com/post/open-source-vs-closed-source-sdk-generators)). SSW recommends it but notes a smaller community. Confidence: medium.
- No MCP, no docs portal, no PR repair, no cross-language behavior matrix.
- Runtime depends on Kiota core libraries (`@microsoft/kiota-bundle` and siblings). That is a second dependency story for API producers who want to publish *their* SDK.

**Customer signal.** Quiet compared with OpenAPI Generator. Complaints cluster on weight and "not how we write X," not on missing enterprise features. No independent usage metric found. Do not invent one.

---

## 6. Orval

**What they sell.** TypeScript-first OpenAPI client generator. Fetch or Axios clients, TanStack Query / SWR / Vue / Angular / Svelte hooks, mocks. Popular for React and Next.js.  
Site: [orval.dev](https://orval.dev/) (fetch timed out 20 August 2026; product description from GitHub README).  
Repo: [orval-labs/orval](https://github.com/orval-labs/orval)  
**6,365 stars. 87 open issues.** (GitHub API, 20 August 2026)

**Pricing.** Free, open source.

**Overlap with Lockstep.** High for TypeScript app clients. None for polyglot SDKs, CLI, MCP, or conformance.

**What they cannot do**

- Python, Go, Java, C#, or any producer-grade multi-language SDK.
- Publish-to-npm-as-your-product workflows of the Speakeasy/Fern kind.
- Cross-language harness or PR repair.

**Customer signal.** SSW and frontend writeups recommend it for React Query. Hate is mostly "TS/React only" and config complexity, not quality collapse. 87 open issues is small relative to Hey API and OpenAPI Generator. That is a count, not a quality score.

---

## 7. Hey API

**What they sell.** OSS TypeScript codegen (`@hey-api/openapi-ts`): SDKs, Zod/Valibot, TanStack Query, 20+ plugins. Python generator is "coming soon" / early. Hosted platform is beta; they "guarantee there will always be a free plan" and have not announced paid prices. Guillermo Rauch quote on the homepage: "OpenAPI codegen that just works." Claims use at Vercel, OpenCode, PayPal, Amazon, Autodesk (homepage logos; not independently audited).  
Site: [heyapi.dev](https://heyapi.dev/), fetched 20 August 2026.  
Repos: [hey-api/hey-api](https://github.com/hey-api/hey-api) **5,279 stars, 555 open issues.** (GitHub API, 20 August 2026)

**Pricing.** Generator: free. Hosted platform: beta, no public paid table. ([Hey API Platform](https://heyapi.dev/openapi-ts/integrations))

**Overlap with Lockstep.** High for TypeScript SDK quality and plugin DX. Low for polyglot, CLI, MCP, conformance.

**What they cannot do**

- Production polyglot SDKs today. Their own site: "Not the right fit if… We don't support your language yet."
- Cross-language behavioral tests or API PR repair.
- A stable enterprise SKU. Platform pricing is unannounced.

**Customer signal**

- Love: homepage quote from Vercel's CEO; 3.6M npm downloads "last week" is a **vendor homepage claim** (20 August 2026). Do not repeat as an audited metric.
- Hate / friction: 555 open issues. Recent bugs include Zod `minProperties` dropped (#4337), dates in body becoming `{}` (#4334), OpenAPI 3.2 `itemSchema` as `unknown` (#4332), TanStack mutation crash on POST SSE (#4330). Pace of change is a stated tradeoff in third-party writeups (LibHunt). Confidence: high that the issues exist; low that they represent overall quality.

---

## 8. Mintlify

**What they sell.** Git-native developer docs (MDX), API playground, web editor, hosted **search MCP** at `/mcp` on the docs host, plus an **admin MCP** (`https://mcp.mintlify.com`) that can edit docs and open PRs. That admin MCP is a docs-writing loop, not an API-conformance loop.  
Docs: [Mintlify MCP](https://www.mintlify.com/docs/ai/model-context-protocol).  
Credits: [Credit pricing](https://www.mintlify.com/docs/credits.md). Pro/Enterprise only. Starter has no AI credits. Overage **$0.01 per credit**. Add-on packs: 15k / $145, 40k / $370, 90k / $800 per month.

**Pricing (official page, 20 August 2026)**  
[mintlify.com/pricing](https://www.mintlify.com/pricing)

| Plan | What the official page states |
| --- | --- |
| Starter | Free start, 5 editor seats, full platform, custom domain, web editor, auth, MCP server, API playground |
| Pro | Unlimited editor seats, Agent / Assistant / Automations, preview deploys, admin APIs. **10,000 credits/month**, $0.01 overage |
| Enterprise | Contact us. SSO, SCIM, RBAC, SLA, security/legal |

The official HTML fetched on 20 August 2026 **does not include a numeric Pro dollar amount**. Third parties disagree ($150, $250, $450). **Do not pick a Pro price.** Confidence: high on seats/credits/overage; **none** on the Pro list price from the official page.

**Overlap with Lockstep.** Low. Mintlify MCP searches or edits *docs*. It does not generate polyglot SDKs or prove client behavior.

**What they cannot do**

- Cross-language SDK generation.
- Behavioral conformance of clients.
- PR repair of the HTTP API. Admin MCP opens *docs* PRs.

**Customer signal.** GitBook's alternative post (competitor) complains about steep Pro pricing and credit overages. That is not a customer survey. No independent NPS or churn number found.

---

## 9. Scalar

**What they sell.** Open-source API client and OpenAPI docs renderer (MIT), plus a cloud for docs, registry, hosted MCP, and paid SDKs. Self-host the renderer for free.

**Pricing (official, 20 August 2026)**  
[scalar.com/pricing](https://scalar.com/pricing)

| Plan | Price | Notes |
| --- | --- | --- |
| Free | **$0** | Hosted OpenAPI docs, API client, 1 editor, 3 APIs, 50 Agent credits |
| Pro | **$72/month** | Custom domains, Git Sync, MDX, hosted MCP, GitHub workflows |
| Enterprise | Custom | SSO/SAML, RBAC, SLAs, migration |
| SDK add-on | **$100/month per language** | TypeScript, Python, C#, Java, PHP, Go. Same add-on on Pro and Enterprise |

One Agent credit = 200 MCP tool calls, or 2 docs-chat messages, or 50,000 tokens.

**Overlap with Lockstep.** Medium: they now sell SDK + MCP + docs from one OpenAPI source, at a published price. That is the transparent commercial alternative to Speakeasy/Fern.

**What they cannot do**

- No published cross-language behavioral harness or API PR repair.
- SDK language set is six, not nine-plus.
- Docs/client is still the center of gravity. SDKs are an add-on.

**Customer signal.** Scalar publishes pointed Fern and Stainless migration pages. Useful as competitive intel, biased as a source. No independent quality study found.

---

## 10. ReadMe

**What they sell.** Hosted developer hubs: guides, interactive API reference, usage metrics, changelog, recipes. AI extras: llms.txt, MCP server, Ask AI add-on.

**Pricing (official, 20 August 2026)**  
[readme.com/pricing](https://readme.com/pricing)

| Plan | Price | Notes |
| --- | --- | --- |
| Starter | **$0/month** | Custom domain, bi-directional sync, interactive ref, metrics, MCP server, llms.txt |
| Pro | **$250/month** billed annually | Branching/reviews, private docs, MDX, changelog, 5 admins, +$20/admin |
| Enterprise | Contact, annual only | Multi-project, no branding, SSO, audit logs, dedicated support |
| Ask AI | **$150/month** add-on on all tiers | |
| Extended logs | **$100/month** add-on | |

**Overlap with Lockstep.** Low. Docs + analytics. MCP is docs/search, not an API tool server generated as a product.

**What they cannot do.** Polyglot SDKs, CLI, cross-language conformance, API PR repair. Code samples in the reference are not a published SDK program.

**Customer signal.** Long-running incumbent. Public complaints are the usual docs-SaaS ones (price, branding, flexibility), not SDK quality. No metric invented here.

---

## 11. Redocly

**What they sell.** OpenAPI-native docs (Redoc), lint, scorecards, mock servers, Realm bundle (Redoc + Revel + Reef). MCP servers on Enterprise. **Respect Monitoring**: Arazzo workflow monitors, usage-priced.

**Pricing (official, 20 August 2026)**  
[redocly.com/pricing](https://redocly.com/pricing)

| Product | Pro | Enterprise | Enterprise+ |
| --- | --- | --- | --- |
| Base (Redoc-class) | **$10/seat/month** (monthly). 1 project, 100 pages, custom domain | **$24/seat/month**. 500 pages, SSO, RBAC, AI search, MCP servers | Custom, yearly |
| Realm (all products) | +**$18/seat/month** | +**$42/seat/month** | |
| Respect Monitoring | First 1,000 requests/month free, then **$10 per 1,000**. Commit tiers from $100/month (20k) | | |

**Overlap with Lockstep.** Low on SDKs. Medium on "is the API still what the spec says" via lint + Arazzo monitors. That is spec/ops health, not client-behavior conformance.

**What they cannot do.** Generate and publish polyglot SDKs. Repair the API from a failing language-client matrix.

---

## 12. Stoplight

**What they sell.** Visual OpenAPI design, style guides, mock servers, hosted docs, Git sync. Governance for API *design*, not client generation.

**Pricing (official, 20 August 2026)**  
[stoplight.io/pricing](https://stoplight.io/pricing)

| Plan | Annual | Monthly | Extra user |
| --- | --- | --- | --- |
| Basic | **$44/month** (3 users) | **$56/month** | $11 / $14 |
| Startup | **$113/month** (8 users) | **$147/month** | $11 / $14 |
| Pro Team | **$362/month** (15 users) | **$453/month** | $22 / $27 |
| Enterprise | Quote | Quote | |

"Code generation" on the Stoplight table is docs/console codegen (snippets), not a Speakeasy-class SDK program. Mintlify's Redocly-alternatives page (competitor) says Stoplight does not offer SDK generation. Confidence: medium.

**Overlap with Lockstep.** Low. Stoplight is for teams still designing the spec. Lockstep is for APIs that already exist.

**What they cannot do.** Polyglot SDKs, CLI, MCP product, cross-language harness, PR repair of implementation vs clients.

---

## 13. Postman

**What they sell.** The API collaboration platform: client, collections, specs, mocks, monitors, Flows, governance. After acquiring **liblab (14 November 2025)** and **Fern (8 January 2026)**, Postman also sells SDK generation and docs.

**Pricing (official, 20 August 2026)**  
[postman.com/pricing](https://www.postman.com/pricing/)

| Plan | Annual | Monthly |
| --- | --- | --- |
| Free | $0 | 1-user core client, 50 AI credits |
| Solo | **$9/month** | **$12/month** |
| Team | **$19/user/month** | **$23/user/month**. Includes "SDK generation & distribution" in 10+ languages |
| Enterprise | **$49/user/month** | **$59/user/month**. Adds SDK auto-distribution to GitHub, npm, Maven, PyPI |

**Overlap with Lockstep.** Medium on SDK generation (via liblab/Fern). High on "we already live in Postman." Low on a dedicated conformance studio or PR repair.

**What they cannot do**

- Postman contract tests are collection scripts, not a cross-language client matrix.
- Free-tier collaboration is gone. That is a sentiment landmine, not a technical limit.
- Quality of "10+ language" SDKs on Team is not independently reviewed in this file.

**Customer signal**

- Hate is loud and recent: free plan cut to **one user**. DEV.to (2026) dates the change to **1 March 2026** and says a 2-person team went from $0 to $19/user/month. ([DEV.to](https://dev.to/devtoolpicks/best-postman-alternatives-for-indie-hackers-in-2026-after-the-pricing-change-4dh6)). Apidog (competitor) says r/webdev and r/QualityAssurance filled with upgrade complaints. **Primary Reddit threads were not retrieved for this file.** Confidence: high that the pricing change is real (official page is 1-user Free); medium that Reddit reacted as described.
- Bruno, Hoppscotch, Insomnia are the named exits. That migration is about the *client*, not SDKs.

---

## 14. Portman (Apideck)

**What they sell.** OSS CLI: OpenAPI → Postman collection with injected contract, variation, integration, and fuzz tests. Run via Newman.  
Repo: [apideck-libraries/portman](https://github.com/apideck-libraries/portman)  
**686 stars. 53 open issues.** (GitHub API, 20 August 2026)  
README: [Port OpenAPI Spec to Postman Collection](https://github.com/apideck-libraries/portman/blob/main/README.md)

**Pricing.** Free (open source). Apideck may sell related services; no Portman SaaS price found.

**Overlap with Lockstep.** Medium on "spec vs live HTTP." Portman proves the *API* matches the spec inside Postman. It does not generate SDKs or compare language clients.

**What they cannot do**

- Cross-language SDK behavior.
- MCP / CLI generation.
- PR repair. Failures are Newman test failures.

---

## 15. Pact / PactFlow (SmartBear)

**What they sell.** Consumer-driven (and bi-directional) contract testing for microservices. Pact OSS in many languages. PactFlow is the hosted broker: `can-i-deploy`, webhooks, SSO, AI-augmented test generation.

**Pricing (official, 20 August 2026)**  
[pactflow.io/pricing](https://pactflow.io/pricing/)

| Plan | Price | Notes |
| --- | --- | --- |
| Starter | **Free** | Unlimited users, **2 integrations**, bi-directional CDC |
| Team | **$127/month** or **$115.42/month** yearly ($1,385) | 10 or 25 users, 50 integrations |
| Enterprise | Quote | SAML, RBAC, SaaS or on-prem |
| Self-hosted Pact Broker | Free OSS | You operate it |

**Overlap with Lockstep.** Low-medium. Both care about "will this break a consumer?" Pact's consumer is another *service*, not "the Python SDK vs the Go SDK vs the CLI."

**What they cannot do**

- Generate SDKs, CLIs, or MCP servers.
- Prove that generated clients are idiomatic or equivalent.
- Open a PR that repairs the HTTP API from a multi-language SDK failure.

**Customer signal.** Love on pact.io is named quotes (ITV, John Lewis, Mastercard, GDS, Atlassian). Those are vendor-selected. Hate in the wild is usually "Pact is hard to roll out," not "Pact is a bad SDK tool." It is not an SDK tool.

---

## 16. Dredd

**What they sell.** Language-agnostic CLI: read API Blueprint or OpenAPI, hit the live API, check responses against documented examples/schemas. Hooks in several languages.  
Docs: [dredd.org](https://dredd.org/en/latest/). OpenAPI 3 is still labeled **experimental**.  
Repo: [apiaryio/dredd](https://github.com/apiaryio/dredd)  
**4,222 stars. 260 open issues. Archived. Last push 11 May 2024.** (GitHub API, 20 August 2026)

**Pricing.** Free. Unmaintained.

**Overlap with Lockstep.** Historical ancestor of "does the implementation match the description." Example replay, not generative fuzz, not SDK matrix.

**What they cannot do.** Anything new. No OpenAPI 3.1-class investment, no SDKs, no MCP, no PR repair. Do not build on Dredd. Cite it as the old shape of the problem.

---

## 17. Schemathesis

**What they sell.** Property-based testing from OpenAPI (2.0, 3.0, 3.1, 3.2) or GraphQL. Hypothesis-powered. Finds 5xx, schema violations, content-type bugs. Stateful sequences. CLI, pytest, GitHub Actions. Every finding ships a minimal `curl`.  
Docs: [schemathesis.readthedocs.io](https://schemathesis.readthedocs.io/en/stable/), fetched 20 August 2026.  
Repo: [schemathesis/schemathesis](https://github.com/schemathesis/schemathesis)  
**3,540 stars. 10 open issues.** (GitHub API, 20 August 2026)

**Pricing.** Free, open source.

**Overlap with Lockstep.** Medium on "the live API is wrong." Schemathesis is the best OSS *server* fuzzer in this list. It does not speak SDKs.

**What they cannot do**

- Generate or compare language clients.
- MCP / CLI products.
- PR repair (it gives `curl` reproducers; a human or agent still writes the fix).
- Vendor homepage says first runs "commonly" find 5–15 bugs. That is their copy, not a study. Do not treat it as a benchmark.

**Customer signal.** Love: JetBrains engineer quote on the docs site (negative-path speed). Trophy case is documented. Hate is usually "noisy on sloppy specs," which is the tool working.

---

## 18. Optic

**What they sold.** OpenAPI diff, breaking-change rules, lint, traffic-to-spec. MIT CLI.  
Repo: [opticdev/optic](https://github.com/opticdev/optic)  
**1,535 stars. Archived. Last push 8 January 2026.** (GitHub API, 20 August 2026)  
Atlassian acquired Optic on **29 April 2024** to fold into Compass. ([Atlassian](https://www.atlassian.com/blog/announcements/optic-acquisition))

**Pricing.** Irrelevant. CLI unmaintained. useoptic.com is not a live product page in this research.

**Overlap with Lockstep.** Historical: "catch breaking changes in CI." Spec-to-spec, not client-to-client.

**What they cannot do.** Anything going forward. Successors people name: `oasdiff` (not researched in depth here). Do not compete with a dead CLI; steal the job (breaking-change CI) only if Lockstep already has the spec in hand.

---

## 19. Speakeasy Gram / MCP (standalone note)

Covered under Speakeasy. Separate because buyers now meet Gram as an **AI control plane**, not "generate MCP from OpenAPI."

**What they sell now (20 August 2026).** Catalog of agents, MCP servers, and Skills. Identity from Okta/Entra/etc. Policy on every tool call. Audit trail. MDM deploy. Customer quotes on [getgram.ai](https://getgram.ai/): MoonPay, Fermat, PlanetScale. Those are vendor quotes.

**What they cannot do for Lockstep's job.** Gram governs *who* an agent can call. It does not prove that the TypeScript SDK, the Python SDK, and the MCP tool wrap the same HTTP behavior, then open a repair PR.

Lockstep should not try to become an enterprise AI control plane.

---

## 20. liblab (Postman)

**What they sell.** Multi-language SDK generator (Python, Java, TypeScript, C#, Go, PHP historically) plus MCP generation. Acquired by Postman on **14 November 2025**. Technology is being folded into Postman ("SDK generation & distribution" on Team/Enterprise). Standalone liblab.com still exists. ([Postman blog](https://blog.postman.com/postman-acquires-liblab/), [liblab post](https://liblab.com/blog/liblab-joins-postman), [Business Wire 14 November 2025](https://www.businesswire.com/news/home/20251114198999/en/Postman-Acquires-liblab-to-Accelerate-Vision-for-a-Unified-API-Lifecycle-Platform))

**Pricing (public, 20 August 2026)**  
[liblab.com/pricing](https://liblab.com/pricing) shows **MCP: $5 per 100 calls**, **100 free MCP calls/month for the first year**. SDK seat/build prices are not on that page.

Historical (April 2024 public launch): Starter **$850/month** annual or **$999/month** monthly, unlimited builds; Advanced contact sales; OSS free. ([liblab blog](https://blog.liblab.com/new-pricing-and-signup/)). Treat as **stale**.

**Overlap with Lockstep.** High on SDK+MCP generation. Now a Postman feature more than a standalone studio.

**What they cannot do.** Published cross-language behavioral harness. API PR repair. Clear standalone SDK price.

**Customer signal.** 2024 HN bake-off ranked liblab behind Stainless/Fern/Speakeasy on maturity. ([HN 40146505](https://news.ycombinator.com/item?id=40146505)). Post-acquisition sentiment is "wait and see if it becomes a Postman checkbox."

---

## 21. APIMatic

**What they sell.** Oldest commercial SDK+docs platform in this list. Idiomatic SDKs, live docs, transformer, validation, CodeGen-as-a-Service, GitHub Actions.

**Pricing (official, 20 August 2026)**  
[apimatic.io/pricing](https://www.apimatic.io/pricing)

| Plan | Price | Notes |
| --- | --- | --- |
| Lite / Starter | **$10/month** | 1 portal, 20 endpoints, REST + 1 language SDK |
| Basic | **$300/month per language** | Up to 5 languages, OAuth 2.0, recipes, DX analytics |
| Business | Quote | Up to 100 endpoints, all 7 languages, pagination, webhooks |
| Enterprise | Quote | SSO, SLAs, spec maintenance, triage |

14-day trial.

**Overlap with Lockstep.** High on "buy SDKs + docs." Low on MCP-as-product and on conformance-as-product.

**What they cannot do.** No public cross-language behavioral harness. No API PR repair. Speakeasy's comparison claims APIMatic TypeScript SDKs pull 41+ dependencies. That is a competitor claim. Confidence: low until reproduced.

**Customer signal.** Enterprise-y, quieter on HN than Stainless/Speakeasy. Hate that does show up is "old DX" and "sales-heavy," not a sourced survey.

---

## 22. Stainless-like forks and replacements

These appeared after 18 May 2026. None are a full Stainless.

### stainful

[stainlu/stainful](https://github.com/stainlu/stainful). MIT. Created **19 May 2026** (day after the acquisition). Reads existing `stainless.yml` + OpenAPI. Targets idiomatic **Python** (and later TypeScript per PyPI 0.6.0). Claims CI diffs against pinned openai-python / anthropic-sdk-python surfaces.  
**90 stars.** (GitHub API, 20 August 2026)

**Cannot do:** full language matrix, hosted Studio, MCP/docs product, enterprise support. Young. Affiliation: none with Stainless/Anthropic (their docs say so).

### opensteel

[opensteelsdk/opensteel](https://github.com/opensteelsdk/opensteel). Created **24 June 2026**. TypeScript-only, aims near byte-identical Stainless TS output. README: not a full replacement; no docs site, no MCP, no Python yet.  
**0 stars.** (GitHub API, 20 August 2026)

### oagen (WorkOS)

Framework to build *your own* emitters from a resolved OpenAPI IR. Not turnkey. WorkOS uses it for seven SDKs. Post: [Stainless alternatives](https://workos.com/blog/stainless-alternatives). Good for teams who want to own the pipeline. Bad as a Lockstep competitor in the "studio" sense. It is a library.

### Scalar / Speakeasy / Fern migration pages

Sales motion, not forks. They exist because the Stainless hole is real.

**Overlap with Lockstep.** These forks prove demand for "keep my `stainless.yml` workflow without Anthropic." They do not prove a conformance harness or PR repair.

---

## Customer love and hate (cross-cutting)

Only sourced items. No scores.

| Theme | Evidence | Confidence |
| --- | --- | --- |
| Handwritten multi-language SDKs do not scale | Brandur (Stripe), Mux, unnamed PM on HN 40146505 (April 2024) | High |
| OpenAPI Generator is the default and the pain | 5,716 open issues (20 August 2026); Mux and Square quotes | High on the issue count; medium on vendor quotes |
| Stainless quality was loved; shutdown was hated | HN 48182281: 531 points, 382 comments (May 2026) | High that the thread exists and is large; do not invent a "% angry" |
| Managed generators are now an acquisition risk | WorkOS 2026 post; HN "competitor bought the plumbing" | High as a stated fear |
| Speakeasy is the like-for-like commercial swap | WorkOS; Speakeasy staff on HN | Medium (interested parties) |
| Fern wins some teams on docs+SDK and OSS generators | Fern site; 2024 HN bake-off | Medium |
| Postman tax on small teams | Official Free = 1 user; DEV.to 1 March 2026 writeup | High on the price change |
| Docs MCP ≠ API MCP | Mintlify/ReadMe/Redocly MCP docs (search or docs-admin) | High |
| Contract-test tools do not generate SDKs | Portman, Pact, Dredd, Schemathesis product pages | High |
| Nobody ships "all language clients failed the same way, here is a repair PR" | Absence across every official page in this file | High as an absence claim; that is the wedge, not a usage stat |

Reddit: this research did not pull primary Reddit threads. Secondary posts *say* r/webdev reacted to Postman's free-tier cut. Do not quote Reddit users you have not read.

---

## Where Lockstep can uniquely win

1. **The Stainless hole, without becoming Anthropic's vendor.** New Stainless signups are closed. stainful/opensteel are incomplete. Speakeasy and Fern will take the "just generate SDKs" money. Lockstep wins if the pitch is: *existing HTTP API → clients + CLI + MCP that we can prove*.

2. **Cross-language behavioral conformance.** Closest attempts:
   - Speakeasy Arazzo tests: per SDK, 2XX only, Enterprise add-on, often mock.
   - Fern: unit + mock + integration *per* SDK.
   - Portman/Dredd/Schemathesis: HTTP vs spec, one process, no language clients.
   - Pact: service↔service contracts.

   None publish: "run the same scenarios through TS, Python, Go, the CLI, and the MCP tools against the live API, and fail if they disagree."

3. **PR repair.** Mintlify admin MCP opens *docs* PRs. Speakeasy/Fern/Stainless open *generated-client* release PRs. Schemathesis gives `curl`. Nobody owns: harness failed → patch the existing API (or the shared client runtime) → open a reviewable PR.

4. **Brownfield HTTP, not a new API program.** Stoplight, Redocly, and Postman sell design-time governance. Lockstep sells "this API already has customers in three languages and an agent."

5. **Honest local/CI ownership.** After Stainless, HN and WorkOS want a pipeline they can run without a lab's blessing. A studio that ejects to files in the repo is easier to trust than another hosted generator that can be acquired.

---

## What Lockstep should not compete on

| Do not fight | Who already owns it | Why you lose |
| --- | --- | --- |
| Pretty docs and MDX design systems | Mintlify, Scalar, ReadMe, Fern Docs | Taste and distribution. MCP-from-docs is a checkbox now. |
| Seat-priced API governance and lint | Redocly, Stoplight | They have style guides, scorecards, and procurement. |
| The API client workspace | Postman, Bruno, Hoppscotch, Scalar client | Postman is hated on price and still default. That war is not yours. |
| 50+ language stubs | OpenAPI Generator | Breadth is their only remaining moat. |
| React Query / frontend hooks | Orval, Hey API | Different buyer (app team, not API producer). |
| Consumer-driven microservice CDC | Pact / PactFlow | Different job. Do not reimplement `can-i-deploy`. |
| Property-based HTTP fuzz | Schemathesis | Integrate or recommend it. Do not rewrite Hypothesis. |
| Enterprise AI control plane | Speakeasy Gram | Identity, MDM, EU AI Act. Wrong company shape. |
| Price dumping on docs seats | Redocly $10/seat, Scalar $72 | You will look expensive and still lose on fonts. |
| Being "the next Stainless generator, but cheaper" | Speakeasy, Fern, Scalar $100/language | That race is funded and crowded. Stainless itself proved the generator gets acquired. |

---

## Working conclusion

The crowded market is **generate clients from OpenAPI** and **host docs**. The empty market is **prove those clients (and the CLI and MCP tools) behave the same against the real API, then repair the API in a PR**.

Speakeasy is the product to study weekly. Fern+Postman is the distribution threat. Stainless is the wound. OpenAPI Generator is the thing customers are escaping. Schemathesis and Portman are allies on the HTTP side, not substitutes. Docs vendors are adjacent noise unless Lockstep starts selling a portal.

If Lockstep ships SDK+CLI+MCP *without* the harness and the repair loop, it is a late Speakeasy. That is not a unique win.

---

## Source list

Official pages fetched 20 August 2026 unless noted.

- [Speakeasy pricing](https://www.speakeasy.com/pricing)
- [Speakeasy create-client-sdks](https://www.speakeasy.com/docs/sdks/create-client-sdks)
- [Speakeasy SDK contract testing](https://www.speakeasy.com/docs/sdks/sdk-contract-testing)
- [Speakeasy choosing an MCP gateway](https://www.speakeasy.com/blog/choosing-an-mcp-gateway)
- [getgram.ai](https://getgram.ai/)
- [latest.sh Speakeasy pricing](https://latest.sh/tool/speakeasy/pricing.md) (verified 16 August 2026)
- [Fern pricing](https://buildwithfern.com/pricing)
- [Fern SDKs](https://buildwithfern.com/sdks)
- [Postman acquires Fern](https://blog.postman.com/postman-acquires-fern/) / [Fern post 8 January 2026](https://buildwithfern.com/post/postman-acquires-fern)
- [Anthropic acquires Stainless](https://www.anthropic.com/news/anthropic-acquires-stainless) (18 May 2026)
- [Stainless is joining Anthropic](https://www.stainless.com/blog/stainless-is-joining-anthropic/)
- [TechCrunch Stainless](https://techcrunch.com/2026/05/18/anthropic-has-acquired-the-dev-tools-startup-used-by-openai-google-and-cloudflare/)
- [HN Stainless generator](https://news.ycombinator.com/item?id=40146505) (24 April 2024)
- [HN Anthropic acquires Stainless](https://news.ycombinator.com/item?id=48182281) (May 2026)
- [WorkOS Stainless alternatives](https://workos.com/blog/stainless-alternatives)
- [OpenAPI Generator](https://github.com/OpenAPITools/openapi-generator)
- [Kiota overview](https://learn.microsoft.com/en-us/openapi/kiota/overview)
- [Hey API](https://heyapi.dev/)
- [Orval](https://github.com/orval-labs/orval)
- [Mintlify pricing](https://www.mintlify.com/pricing) / [credits](https://www.mintlify.com/docs/credits.md) / [MCP](https://www.mintlify.com/docs/ai/model-context-protocol)
- [Scalar pricing](https://scalar.com/pricing)
- [ReadMe pricing](https://readme.com/pricing)
- [Redocly pricing](https://redocly.com/pricing)
- [Stoplight pricing](https://stoplight.io/pricing)
- [Postman pricing](https://www.postman.com/pricing/)
- [Postman acquires liblab](https://blog.postman.com/postman-acquires-liblab/) (14 November 2025)
- [liblab pricing](https://liblab.com/pricing)
- [APIMatic pricing](https://www.apimatic.io/pricing)
- [Portman](https://github.com/apideck-libraries/portman)
- [Pact](https://pact.io/) / [PactFlow pricing](https://pactflow.io/pricing/)
- [Dredd](https://dredd.org/en/latest/) / [apiaryio/dredd](https://github.com/apiaryio/dredd)
- [Schemathesis](https://schemathesis.readthedocs.io/en/stable/)
- [Optic repo](https://github.com/opticdev/optic) / [Atlassian acquisition](https://www.atlassian.com/blog/announcements/optic-acquisition) (29 April 2024)
- [stainful](https://github.com/stainlu/stainful) / [opensteel](https://github.com/opensteelsdk/opensteel)
- [DEV.to Postman 2026 pricing](https://dev.to/devtoolpicks/best-postman-alternatives-for-indie-hackers-in-2026-after-the-pricing-change-4dh6)

GitHub star/issue counts: GitHub API, 20 August 2026, for the repos named above.
