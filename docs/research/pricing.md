# Pricing

Date retrieved: 2026-08-20.

Lockstep sells a fixed kit plus a monthly retainer. This file records public analogue prices, then recommends numbers with a capacity model. No invented vendor list prices. Where pages disagree, both are cited.

Recommended package (see last section):

| Offer | Price | What it is |
| --- | --- | --- |
| Audit | $5,000 | Two weeks. Credited if they buy a kit. |
| Starter kit | $22,000 | One API, 1–2 languages, SDK + CLI + curated MCP + conformance on a bounded resource set. |
| Growth kit | $42,000 | Full public API, 2–3 languages, CI, PR repair, skill packs. |
| Retainer, keep | $6,000 / month | 12 hours. Drift watch, regen, one language repair path. |
| Retainer, hold | $8,000 / month | 16 hours. Two languages, MCP retune, changelog PRs. |

These sit under Speakeasy-class multi-language software spend over a year, under a US/EU agency API build, and in the same band as published boutique DX retainers. They are above a solo "maintainer" floor. That is intentional.

---

## Analogues: SDK platforms

### Speakeasy

Official pricing page, retrieved 2026-08-20: [speakeasy.com/pricing](https://speakeasy.com/pricing).

What the live page actually shows:

- Product frame is "AI control plane" / MCP.
- Enterprise: **Tailored**. No public dollar amount.
- FAQ, quoted: "LLM performance starts to drop significantly when an MCP server has 30-40 tools."

Official docs, retrieved 2026-08-20: [SDK introduction](https://www.speakeasy.com/docs/sdks/introduction).

> New accounts start with a 14-day free trial of Speakeasy's business tier … At the end of the trial, accounts will revert to the free tier. No credit card is required. Free accounts can continue to generate one SDK with up to 50 API methods free of charge.

Speakeasy's own comparison post (no publish date on the fetched page): [Choosing an SDK vendor](https://www.speakeasy.com/blog/choosing-an-sdk-vendor).

> Paid plans start at **$250/month** and unlock features like pagination support and multi-language output. … You'll need the **$600/mo** Pro plan to access OAuth, pagination, and webhook support.

Third-party machine-readable capture (APIs.io / api-evangelist), retrieved 2026-08-20: [Speakeasy plans](https://apis.io/plans/speakeasy/speakeasy-plans-pricing/) and [GitHub summary](https://github.com/api-evangelist/speakeasy-api).

> Business — $720/month ($600/month billed annually), licensed **per language**.

| Source | Date / retrieved | Number | Confidence |
| --- | --- | --- | --- |
| speakeasy.com/pricing | 2026-08-20 | MCP Enterprise: tailored only | High (what the page shows now) |
| Speakeasy docs | 2026-08-20 | Free: 1 SDK, 50 methods, 14-day Business trial | High |
| Speakeasy blog | retrieved 2026-08-20 | Paid from $250/mo; Pro $600/mo | Medium (vendor blog, may be stale vs current page) |
| APIs.io / api-evangelist | retrieved 2026-08-20 | Business $720/lang/mo, $600/lang/mo annual | Medium (scraped; not visible on the live pricing page this pass) |

**How to use this.** Do not tell a prospect "Speakeasy is $720." Tell them: Speakeasy's public page is quote-based for MCP. Their docs still advertise a 50-method free SDK. Older public captures and Speakeasy's own blog put paid SDK seats in the **$250–$720 per language per month** band. Three languages for a year at $600/lang/mo is **$21,600**. That is software only. It does not include a hand-written CLI, a curated MCP, or a cross-language conformance harness.

### Fern

Official pricing page, retrieved 2026-08-20: [buildwithfern.com/pricing](https://buildwithfern.com/pricing).

| Plan | Price | Notes |
| --- | --- | --- |
| Hobby | $0 / mo | 2 members, 250 AI credits, custom domain, API explorer |
| Team | $150 / mo | Page shows yearly/monthly toggle and "Save 25%". 5 members, 1,000 AI credits |
| Enterprise | Custom | SSO, RBAC, self-hosting, dedicated Slack |

The public grid is a **docs** grid. SDK rows on the same page include "MCP server" as Custom on lower tiers. Scalar's comparison (July 2026), written by a competitor, states:

> Fern's free SDK tier caps at **50 endpoints** … Enterprise is priced "per SDK, billed annually" with no published rate.

And:

> SDK pricing: Scalar $100/month per target, published. Fern: "Per SDK, billed annually", contact sales.

Source: [Scalar vs Fern](https://scalar.com/resources/compare/fern) (as of July 2026). Treat as medium. It links Fern's own docs.

Speakeasy's blog (same undated post as above) claims:

> Fern's starter plan begins at **$250/mo per SDK** for up to 50 endpoints.

Confidence: medium. That number is not on Fern's live Team tile ($150/mo), which looks like docs.

APIs.io Fern capture (source URL `buildwithfern.com/pricing`, file dated 2026-05-04 / 2026-05-22): Hobby $0, Team $150/mo, Enterprise custom. Aligns with the live page. [YAML](https://raw.githubusercontent.com/api-evangelist/fern/refs/heads/main/plans/fern-plans-pricing.yml).

**How to use this.** Fern Team at $150/mo is a docs seat, not a multi-language SDK contract. Serious SDK work is sales-led and annual. Lockstep should not try to undercut $150. That is a different product.

### Stainless (context, not a current analogue to copy)

Official pricing page still exists: [stainless.com/pricing](https://www.stainless.com/pricing), retrieved 2026-08-20.

What rendered in this pass:

- Free: **$0**, up to 5 generators, ≤25 endpoints, 5 seats.
- Starter / Pro / Enterprise exist as plan names.
- Dollar amounts for paid tiers did not appear in the fetched HTML (client-rendered).
- FAQ text: overage "at a rate per live SDK/endpoint/month" on Starter or Business.

Speakeasy's blog attributes to Stainless: Scale-up **$250/month per SDK** (50 endpoints), Business **$800/month per SDK** (200 endpoints). Confidence: medium, competitor-written, and pre-acquisition.

Stripe, 2026-06-15: "Stainless (founded by a former Stripe engineer and recently acquired by Anthropic)." Source: [Stripe engineering](https://stripe.dev/blog/how-api-changes-flow-into-stripes-developer-products).

Do not sell against Stainless as a living self-serve vendor until their first-party page says they still take new customers. The acquisition is a demand signal (Anthropic bought the SDK/MCP factory) and a possible displaced-customer list, not a price list to copy.

### Scalar (extra public number)

[Scalar vs Fern](https://scalar.com/resources/compare/fern), July 2026:

> Scalar publishes its price: **$100/month per SDK target**.

High for Scalar's own published rate. Useful as the low end of "generated SDK as software."

---

## Analogues: boutique DX and retainers

These are not SDK factories. They are the closest public retainers for "senior person, API/devtools company, monthly."

### Yalla DevRel

[yalladevrel.com](https://yalladevrel.com/), retrieved 2026-08-20. Principal: Ben Greenberg. Month-to-month Stripe checkout.

| Offer | Price |
| --- | --- |
| Advisory retainer | $4,000 / month |
| Growth retainer | $8,000 / month |
| Embedded (fractional Head of DevRel) | from $15,000 / month |
| One-time DX / marketing / community assessment | $5,000 each, 2 weeks, credited to first retainer month |
| Band they publish | $4,000–$15,000+ / month |

They also say "most DevRel agencies start around $30K per quarter" and a senior full-time DevRel hire is "$200K+ fully loaded." Confidence: high for their own prices, medium for the agency comparison (their claim).

### nyk consulting

[nyk.dev/consulting](https://www.nyk.dev/consulting), retrieved 2026-08-20. Page stamped "as of 2026-08-17." Founder-led, Estonia invoice, fixed bands.

| Offer | Price | Hours / shape |
| --- | --- | --- |
| Agent Reliability Audit | $4,000–$7,000 | 2 weeks |
| Agent OS Setup | $8,000–$12,000 | 2–4 weeks |
| Maintainer retainer | $2,500–$5,000 / month | Hours capped in writing |
| Advisory | $3,000–$6,000 / month | Weekly call, not a ticket mill |

> Agent stacks decay: prompts drift, model versions move, integrations change their APIs … Standard practice is to budget 15-30% of build cost per year to hold a system steady.

Confidence: high for their prices. The 15–30% of build cost per year is stated as "standard practice," not sourced. Treat as a rule of thumb, not a study.

### Tessa Kriesel (DevRel / docs)

[tessakriesel.com/work-with-me](https://tessakriesel.com/work-with-me/), retrieved 2026-08-20 via search fetch.

- Docs Engine: **$20,000** one-time.
- Optional tuning retainer: **$4,000 / month**.
- Operate-it-for-you: **$5,000 / month**.

Confidence: high if the live page still matches. This pass used the fetched page body.

### Layer3 Labs (AI consulting, not DX)

[AI Consulting Rates & Pricing in 2026](https://www.layer3labs.io/guides/ai-consulting-rates-pricing), retrieved via search 2026-08-20.

They publish retainers **$2,500–$15,000 / month**, and an hour-bank example: "20 hours/month at $175/hr = $3,500/month." Their own rate: **$175–$225 / hour**. Confidence: medium (their marketing guide).

---

## Analogues: API integration and SDK build shops

These are one-time build quotes, usually for the API itself or a hand-written SDK, not a conformance harness.

| Source | What they quote | Retrieved | Confidence |
| --- | --- | --- | --- |
| [ZTABS, API development cost 2026](https://ztabs.co/cost/api-development) | Mid API $20K–$50K; enterprise platform $50K–$100K; US/EU agency $28K–$90K; senior agency **$90–$170/hr** | 2026-08-20 (search + page) | Medium (vendor blog) |
| nyk Agent OS | $8K–$12K install | 2026-08-20 | High (their checkout band) |
| Tessa Docs Engine | $20K | 2026-08-20 | High |
| Yalla DX assessment | $5K | 2026-08-20 | High |

A Chennai shop page that quoted $5K–$40K SDK builds returned 404 when fetched (hendoi.in). Do not cite those numbers.

There is no trustworthy public "API integration agency menu" with a single number. The usable band for a senior, US-facing, multi-language client build is **$20K–$50K** for a bounded SDK, **$40K–$90K** if you are replacing an agency that would also design the API. Lockstep is not designing their API. Price below the agency API build, above a single generated language.

---

## What the analogues imply

| Analogue | Annualized | What you get | What you do not get |
| --- | --- | --- | --- |
| Scalar | $1,200 / language | Generated SDK | Harness, CLI craft, curated MCP |
| Fern Team | $1,800 | Hosted docs | Multi-language SDK contract |
| Speakeasy blog / scrapes | $3,000–$8,640 / language | Generated SDK + toolchain | Cross-language behavioral tests |
| Speakeasy 3 languages @ $600/mo | $21,600 | Regeneration | Hand-quality CLI/MCP, HTTP oracle |
| Yalla Growth | $96,000 | Senior DevRel execution | Code |
| nyk Maintainer | $30,000–$60,000 |  hours on a live agent stack | API surfaces |
| US/EU API agency project | $28,000–$90,000 once | An API, sometimes an SDK | Ongoing conformance |

Lockstep's job is closer to "Stainless-quality surfaces plus a test oracle, delivered as a studio," not closer to Yalla. Price the kit like a senior build. Price the retainer like Yalla Advisory / nyk Maintainer plus extra hours, because the work is code, not Slack advice.

---

## Capacity model

Assumptions, stated so they can be wrong in public:

1. Delivery is one senior engineer (founder). No junior leverage in year one.
2. Internal loaded cost: **$150 / hour**. That is a planning cost, not a client rate. Turkey-based, US-priced delivery. If you hire US/EU help, raise this to $200.
3. Sustainable billable hours: **80 / month**. 100 is a sprint month. 120 is a burnout month.
4. First three kits are slow. After the harness exists, hours drop.
5. Target contribution margin (price minus loaded hours): **55%+** after kit 3. First kits may land at 35–45%. That is R&D paid by the customer, which you should not pretend is product margin.

### Hours per offer

| Offer | Hours, kits 1–3 | Hours, kit 4+ | Loaded cost @ $150 | Price | Margin, first | Margin, later |
| --- | --- | --- | --- | --- | --- | --- |
| Audit | 16 | 12 | $2,400 / $1,800 | $5,000 | 52% / 64% | Credited into kit |
| Starter kit | 80 | 45 | $12,000 / $6,750 | $22,000 | 45% | 69% |
| Growth kit | 160 | 90 | $24,000 / $13,500 | $42,000 | 43% | 68% |
| Retainer keep (12h) | 12 | 10 | $1,800 / $1,500 | $6,000 | 70% | 75% |
| Retainer hold (16h) | 16 | 14 | $2,400 / $2,100 | $8,000 | 70% | 74% |

Hours include: spec audit, IR, generation, idiomatic pass, MCP curation, CLI UX, conformance scenarios, CI, handoff call, and one revision round. They do not include: redesigning the customer's API, writing their product docs site, or on-call.

If a Starter kit's API has more than ~40 operations or nasty `oneOf` graphs, it is a Growth kit. Do not discount. Change the SKU.

### Monthly capacity

At 80 hours:

- 1 Starter kit (45h later) + 1 keep retainer (10h) + 1 hold retainer (14h) = 69h. Slack for sales and harness work.
- Or 2 keep retainers + 1 hold + no kit = 36h. Too empty. Do not stockpile retainers without kits. The harness only improves if you ship kits.
- A Growth kit in a first-three month (160h) **does not fit** a solo 80h month. Split it across two calendar months, or do not sell Growth until kit 3 is done.

Year-one mix that fits a solo:

| Quarter | Work | Cash in (if sold) |
| --- | --- | --- |
| Q1 | 2 audits + 1 Starter (slow) + 0–1 retainer ramp | $5K + $5K + $22K + $6K × 1 |
| Q2 | 1 Starter + 1 Growth started + 2 retainers | $22K + $21K (half Growth) + $12K |
| Q3 | Finish Growth + 1 Starter (faster) + 3 retainers | $21K + $22K + $18K |
| Q4 | 1 Starter + 4 retainers + harness productization | $22K + $24K |

Rough year-one revenue if that pipeline fills: **~$200K**. That is a plan, not a forecast. Do not put it on the website.

Break-even vs loaded cost: four Starter kits at later-hours (45h) plus four $6K retainers for a year is $88K kits + $288K retainers if you had 4 retainers × 12 months. You will not have that in year one. Treat retainers as the productization goal, kits as the wedge.

nyk's 15–30% of build cost per year, applied to a $22K kit, is $275–$550 / month. That is too cheap for drift + MCP retune. Ignore that rule for Lockstep. Use hours.

---

## Recommended numbers, and why these exact ones

**Audit $5,000.** Matches Yalla's DX assessment and sits in nyk's $4–7K audit band. Two weeks. Written report: spec vs HTTP, language gaps, MCP tool-count estimate, kit recommendation. Credit 100% if they buy a kit within 60 days. This is the only number that should be on a public page without a call.

**Starter kit $22,000.** Above Scalar × 2 languages × 12 months ($2,400). Below a Speakeasy-class 2-language year at $600/mo ($14,400) plus your labor, so a buyer who only wants generation will not pick you (good). Below ZTABS-class agency API builds. Equal to a serious docs/SDK project (Tessa $20K). 45 hours later at $150 is $6,750 cost, 69% margin. First kits at 80 hours still clear 45%.

**Growth kit $42,000.** Two Starters minus a bundle discount, plus CI and a third language. Still under a $50K+ agency platform quote. First Growth (160h) is a two-month job. Say that in the SOW.

**Retainer $6,000 / $8,000.** Above nyk Maintainer ($2.5–5K) because we own generated code in several languages, not one agent repo. Aligned with Yalla Advisory ($4K) and Growth ($8K). 12 hours at a $500 blended package rate, not $150. If they want a Slack-only sounding board, send them to Yalla. If they want the suite to stay green, they pay $6K.

Do not sell hourly to the customer. Use hours only internally. If they ask, the implied rate on the $6K / 12h retainer is $500/hour of reserved capacity, not $150. That is how you pay for context switching and for the months they do not burn the full bank.

Overage: $400 / hour, billed in 2-hour blocks, only after the monthly cap. Put the cap in the SOW.

### What not to charge

- Per-language SaaS seat. That is Speakeasy's meter. We are not them yet.
- Per-tool MCP usage. Speakeasy's live page meters tool calls. We are not hosting their MCP at volume in year one.
- $250/mo self-serve. That price buys a generator account, not a harness. Taking it would fill the calendar with unpaid support.

### When the harness becomes a product

After 5 kits, if generation + conformance is under 20 hours, add a software SKU:

- Hosted harness: **$800 / month** for one API, two languages, CI webhooks.
- Still require the kit for the first install.

Until then, do not put a SaaS price on the site. It will be a lie.

---

## Sales math to say out loud

A prospect with TypeScript only, Python requested, MCP requested:

| Path | Year 1 cash | What they have in December |
| --- | --- | --- |
| OpenAPI Generator, in-house | $0 software + 80–200 staff hours | Clients people file issues about (`pain.md` §2) |
| Scalar 2 targets | $2,400 | Two generated SDKs |
| Speakeasy-class 2 languages @ $600/mo | $14,400 | Regenerated SDKs, spec-quality dependent |
| Lockstep Starter + 9 months keep retainer | $22,000 + $54,000 = $76,000 | SDK + CLI + curated MCP + suite + PRs |
| Lockstep Starter + 9 months only (no extra) | $22,000 + $54,000 | Same, if they stay |
| Cheaper Lockstep path: Starter + 6 months | $22,000 + $36,000 = $58,000 | Same surfaces, shorter watch |

$58–76K is expensive next to Scalar. It is cheap next to a $200K DevRel hire (Yalla's comparison) and next to Stripe's internal pipeline. Sell it to companies that already feel the Stripe-shaped problem at a smaller scale: two languages that disagree, an MCP dump that burns 30K tokens, no CLI a coding agent can trust.

If they only want a TypeScript client from a clean spec, we are the wrong vendor. Say that on the call.

---

## Open pricing questions

1. Confirm Speakeasy's current SDK list price with a logged-in account or a sales quote. The public page no longer shows it.
2. Trademark and invoicing entity (personal vs company) before publishing $ figures.
3. Whether a $5,000 audit can be productized as a scripted HTTP-vs-spec report. If yes, later hours drop and the audit stays $5,000 with higher margin.
4. Stainless leftover customers after the Anthropic acquisition: possible inbound. Do not price-match a dead SKU. Price the kit.
