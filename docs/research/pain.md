# Pain taxonomy

Lockstep is a DX studio for companies that already have an HTTP API. This file records public evidence that those companies already feel pain in seven places: SDK drift, generated-client hate, OpenAPI lies, missing official SDKs, MCP tool explosion, CLI wrappers, and agent API consumption.

Every quote below is copied from a public page. Retrieval date is 2026-08-20 unless a source has its own publish date. Reddit search in this pass did not return quote-quality dated threads, so the public-forum layer is Hacker News plus GitHub issues and official changelogs. Do not treat that as "Reddit has no pain." It means this file does not invent Reddit voices.

Confidence key:

- High: first-party page, dated issue, or dated changelog.
- Medium: vendor comparison, competitor write-up, or secondary recap of a first-party page.
- Low: inference from the quote, not a number the source measured.

---

## 1. SDK drift

**Claim.** API companies publish more than one client. Languages do not stay in lockstep. New API surface lands in TypeScript first. Go, Python, CLI, and docs lag. Even Stripe, which invests in this as infrastructure, calls the sync problem "significant."

**Evidence.**

Stripe, 2026-06-15, first-party engineering post. High.

> When a Stripe engineer makes changes to an API, merging the PR is just the beginning. Stripe maintains a vast developer product suite that needs to stay in sync with the API changes we frequently ship: The official SDKs need to have new versions published across seven different languages and three release channels. The CLI, Shell and API Explorer need to be updated to include the new functionality. The API Reference needs to reflect the new API shape… Keeping all of this in sync is a significant challenge.

Source: [How API changes flow into Stripe's developer products](https://stripe.dev/blog/how-api-changes-flow-into-stripes-developer-products) (2026-06-15).

Stripe again, same post, on what happens when the internal spec splits:

> Preview support for v2 APIs in the CLI was shut down entirely because the maintenance burden was too high. Stripe Shell didn’t support v2 APIs at all. The situation was already unsustainable.

Same URL.

stripe-go users hit the lag in public issues. High.

> you are correct that the Go SDK does not have full v2 support yet, but you can use the Custom requests feature to make calls to v2 APIs

Source: Stripe staff on [stripe-go#1959](https://github.com/stripe/stripe-go/issues/1959) (issue opened around the Event Destinations request; staff reply is on the public thread). The same repo README still tells users on older majors that "New features and bug fixes are released on the latest major version" and older majors "will not be receiving any updates." Retrieved 2026-08-20 from [stripe/stripe-go](https://github.com/stripe/stripe-go).

A community Go SDK for Mistral states the tracking problem in the README. High as a statement of that project's practice, not as a Mistral official claim.

> There is no official Go SDK from Mistral AI (only Python and TypeScript). … This SDK tracks the official Mistral OpenAPI spec as its primary reference … A daily GitHub Action monitors the spec for changes.

Source: [VikingOwl91/mistral-go-sdk](https://github.com/VikingOwl91/mistral-go-sdk) (retrieved 2026-08-20).

**What this is not.** This is not "generated SDKs never update." Stainless, Speakeasy, and Fern sell regeneration. Drift still exists when the generator is language-uneven, when the spec is wrong (section 3), or when one surface (CLI, MCP, docs) is not on the same pipeline.

**Implication for Lockstep.** The wedge is not "we generate TypeScript." It is "TypeScript, Python, CLI, and MCP run the same scenarios. The language that lies gets a failing CI job and a PR."

---

## 2. Generated-client hate

**Claim.** Developers do not hate clients. They hate clients that compile-fail, import-fail, or feel unlike the language. OpenAPI Generator is the default OSS answer and the default object of that hate. Commercial generators exist because this pain is old and unpaid.

**Evidence.**

Hacker News, 2023-05-31. High.

> Basically it sucks, or at least it sucks in enough languages to spoil it. The value prop here is define the API once, code gen the client for Ruby, Python and Scala … Often there are a half dozen clients for each language, often they are simply broken (the generated code just straight up doesn't compile). Of the ones that do work, you get random PRs accepted that impose a completely different ideological approach to how the client works.

Source: [mbell on OpenAPI v4 / Moonwalk](https://news.ycombinator.com/item?id=36145131) (2023-05-31).

Hacker News, 2020-02-21. High.

> I've found the openapi-generator client in Python to be pretty horrific to use; very un-idiomatic, hard to follow, and poorly documented.

Source: [theptip on OpenAPI 3.0.3](https://news.ycombinator.com/item?id=22381447) (2020-02-21).

Hacker News, 2024-08-14, Kiota thread. High.

> My team evaluated adopting kiota and we found the ergonomics to be really poor and the generated libraries to be needlessly over complicated and difficult to use. … Which sucks, because the alternatives aren’t much better.

Source: [Atotalnoob](https://news.ycombinator.com/item?id=41248320) (2024-08-14).

Same thread:

> Yeah, now I'm just writing openapi yamls by hand and separately I write necessary code. Generators are so bad that I'm not going to use them.

Source: [vbezhenar](https://news.ycombinator.com/item?id=41248472) (2024-08-14).

Hacker News, 2021-02-05. High.

> The great thing about OpenAPI is it has tools that automatically generates client code. However, those generators are either buggy or may require us to customize the generator.

Source: [Ask HN: Should we waste hours writing REST API clients?](https://news.ycombinator.com/item?id=26033774) (2021-02-05).

GitHub, OpenAPI Generator, 2026-02-03. A production team (Simplisafe author handle) rejected the TypeScript generator. High.

> I have decided not to use it because of the following issues associated with generating clients (adapters) in typescript. This generator has several significant limitations that make it unsuitable for our production use.

They list non-idiomatic `.replace()` URL building, duplicate method names that fail TypeScript compile, and reserved-word `_delete`. Source: [OpenAPITools/openapi-generator#22892](https://github.com/OpenAPITools/openapi-generator/issues/22892) (opened 2026-02-03).

GitHub, 2024-02-20, still open a year later. High.

> I am really sorry; I lost my inspiration to use openapi-generator. … I patched the client, and it started working, but then it broke again on some API methods. So, I threw it out. The idea is great, but the implementation is not that great for now.

Source: [caiiiycuk on #17910](https://github.com/OpenAPITools/openapi-generator/issues/17910) (opened 2024-02-20). Follow-up 2025-02-17:

> Tried 7.11.0, got a "partially initialized module" error but in a different place. 6.x breaks at runtime. Even tried to generate Java instead, and got a bunch of compile errors … After over 3 hours of trying to find any way to use the generator for YouTrack, I've also given up.

Source: chylek-qr on [OpenAPITools/openapi-generator#17910](https://github.com/OpenAPITools/openapi-generator/issues/17910) (2025-02-17).

GitHub, 2025-03-07. High.

> The generated Python client is unable to call any endpoint.

Source: [OpenAPITools/openapi-generator#20826](https://github.com/OpenAPITools/openapi-generator/issues/20826) (opened 2025-03-07, closed after a urllib3 pin).

GitHub, 2020-09-23, the question that still reads current. High.

> I'd actually like to know if people successfully use this tool to generate code that runs in production because my experiences are pretty bad so far.

Source: [OpenAPITools/openapi-generator#7490](https://github.com/OpenAPITools/openapi-generator/issues/7490) (opened 2020-09-23). Reply the next day:

> You are definitely not alone. I have exactly the same problems as you and I don't understand how people use it to generate the api clients … It just doesn't work!

Source: illia-loshchinin on [OpenAPITools/openapi-generator#7490](https://github.com/OpenAPITools/openapi-generator/issues/7490) (2020-09-24).

Plaid shipped generated SDKs and users still complained. High.

> speaking as a user of their new python sdk, the end result is underwhelming. … instead of using DoSomething("US"), they want DoSomething(SomePlaidCountry("US")). It gets extremely verbose

Source: [scrollaway on HN](https://news.ycombinator.com/item?id=28548688) (2021-09-16). Plaid's author replied the same day:

> There's also the final reality that the generator we chose to use defaults to this behavior. We didn't find a better OpenAPI generator out there.

Source: [stephenjayakar](https://news.ycombinator.com/item?id=28554230) (2021-09-16). A third comment in that thread names the maintainer vs consumer split:

> There are strong advantages for maintainers to generate from an OpenAPI spec, but I get the feeling consumers (devs, implementers) don’t like them as much.

Source: [RileyJames](https://news.ycombinator.com/item?id=28549088) (2021-09-16).

**Implication for Lockstep.** Generation is table stakes. Idiomatic output plus a conformance suite is the product. If Python is a lazy import soup and TypeScript is fine, that is a failing test, not a taste argument.

---

## 3. OpenAPI lies

**Claim.** A published OpenAPI file is often not a description of the live API. Generators then encode the lie in every language. Spec-to-spec diffs cannot catch this. You have to hit the API.

**Evidence.**

APIContext white paper, 2024-08-01. High for their sample. Their sample is "hundreds of leading APIs," not the whole internet.

> We tested hundreds of production APIs against their own published descriptions. Almost 30% of published APIs did not match the APIs in operational use.

Key findings on the same page:

> 75% of APIs we tested had nonconformant endpoints. Shockingly, 25% of production APIs did not conform to their descriptions for ANY endpoint in our testing. … Only 48% of the APIs we evaluated had public, official OpenAPI Descriptions available. 89% of descriptions have not been updated in the previous six months.

Source: [API Drift: OpenAPI Specs in the Real World](https://apicontext.com/resources/api-drift-white-paper) (published 2024-08-01).

Directus, 2026-06-09, first-party tracking issue. High.

> During the audit performed for PR directus/directus#27316, a significant number of gaps were found between the `@directus/specs` package and the actual REST API surface of `@directus/api`.

The issue then lists undocumented paths, missing methods, and status-code mismatches (for example export responding 204 while documented as something else). Source: [directus/directus#27700](https://github.com/directus/directus/issues/27700) (opened 2026-06-09, still open as of 2026-08-12).

The same class of lie shows up in tools built only because specs are wrong. Etch's README (retrieved 2026-08-20):

> Specs can be outdated, incomplete, or just wrong. Etch catches what the API *actually returns*, not what the docs say it should return.

Source: [ojuschugh1/etch](https://github.com/ojuschugh1/etch). Treat as product copy, not a measurement. Confidence: medium as a market signal (people build this), low as a statistic.

Accord's README states the operational rule:

> Each logged violation is either a spec that doesn't match reality, or an endpoint that doesn't match its spec. Fix whichever is wrong.

Source: [fissible/accord](https://github.com/fissible/accord) (retrieved 2026-08-20).

Speakeasy's own vendor-comparison post admits the generator is only as good as the document. Medium (vendor blog, retrieved 2026-08-20; page has no visible publish date on the fetched copy).

> As Speakeasy relies on your OpenAPI documents to generate SDKs, the quality of those documents directly impacts the results.

Source: [Choosing an SDK vendor](https://www.speakeasy.com/blog/choosing-an-sdk-vendor).

**Implication for Lockstep.** Do not take OpenAPI as the oracle. Take HTTP as the oracle. The spec is input. The harness compares surfaces against live responses. If the spec and the server disagree, the report says which one, and the kit includes a spec patch or a server note.

---

## 4. Missing official SDKs

**Claim.** Many APIs ship TypeScript and Python, then stop. Other languages get community wrappers that lag, or raw `reqwest` / `curl`. Buyers will pay for an official-feeling client in the language they already run in production.

**Evidence.**

Anthropic, official Rust SDK request, 2026-05-17. High.

> As of May 2026, the official SDK lineup is Python, TypeScript, Java, Go, Ruby, C#, PHP, and the `ant` CLI. Every language that was "in the pipeline before Rust" has shipped.

The same issue describes the workaround:

> Without an official Rust SDK, that integration is: Direct `reqwest` POST to `/v1/messages`. Hand-rolled `serde::Deserialize` types … No streaming, no retry/backoff, no tool-use plumbing. It works. But every line of it is code I asked Claude Code to write knowing I'd throw it out the day an official crate ships, roughly 10x more LOC than the actual feature warrants.

And:

> The current Rust Anthropic ecosystem is four single-maintainer wrappers … all lagging API features. Community SDKs accumulating around an absent official one is the gap an Anthropic-maintained crate would close.

Source: [anthropics/anthropic-sdk-python#1559](https://github.com/anthropics/anthropic-sdk-python/issues/1559) (opened 2026-05-17).

Claude Agent SDK, Go request. High as a statement of current official support.

> Currently, the SDK only supports TypeScript/JavaScript (`@anthropic-ai/claude-agent-sdk`) and Python (`claude-agent-sdk`), but there's no official Go implementation. … Go developers must: Use HTTP API calls directly … Spawn separate Node.js or Python processes … Use third-party unofficial libraries (potential security and maintenance concerns).

Source: [anthropics/claude-agent-sdk-python#498](https://github.com/anthropics/claude-agent-sdk-python/issues/498) (retrieved 2026-08-20).

Mistral, community Go SDK README, cited in section 1. High as a market gap statement from a maintainer who tracks the official spec daily.

**Implication for Lockstep.** The first sale is often "Python and Go that match the TypeScript you already published," not a seventh generator language. Missing official SDKs are a door. Drift after they exist is the recurring revenue.

---

## 5. MCP tool explosion

**Claim.** Naive MCP servers map one HTTP operation to one tool. Agents then see 40 to 100 tools. Selection accuracy drops. Token cost is paid on every session, including sessions that never call the API. First-party vendors are already consolidating tools and adding search because of this.

**Evidence.**

Anthropic engineering, 2025-11-24. High.

> That's 58 tools consuming approximately 55K tokens before the conversation even starts. Add more servers like Jira (which alone uses ~17K tokens) and you're quickly approaching 100K+ token overhead. At Anthropic, we've seen tool definitions consume 134K tokens before optimization.

They measured a typical load:

> All tool definitions loaded upfront (~72K tokens for 50+ MCP tools) … Total context consumption: ~77K tokens before any work begins.

With Tool Search:

> Total context consumption: ~8.7K tokens … This represents an 85% reduction in token usage … Opus 4 improved from 49% to 74%, and Opus 4.5 improved from 79.5% to 88.1% with Tool Search Tool enabled.

Source: [Introducing advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use) (published 2025-11-24).

Speakeasy pricing FAQ, retrieved 2026-08-20. High as Speakeasy's own published guidance.

> LLMs tend to struggle as the number of tools increases. Therefore, you're better off having more servers with fewer tools. … LLM performance starts to drop significantly when an MCP server has 30-40 tools. LLMs work best with focused, curated toolsets rather than access to every possible tool.

Source: [speakeasy.com/pricing](https://speakeasy.com/pricing).

GitHub Changelog, 2025-10-29. High. GitHub is consolidating tools because the raw catalog was too large.

> We’ve also continued to decrease the footprint of the GitHub MCP Server by consolidating more tools into fewer, more powerful tools. … merging more related tools into unified, multifunctional ones. … making configurations leaner, AI reasoning clearer, and performance faster.

Source: [GitHub MCP Server now comes with server instructions, better tools, and more](https://github.blog/changelog/2025-10-29-github-mcp-server-now-comes-with-server-instructions-better-tools-and-more/) (2025-10-29). Earlier, 2025-10-14:

> Updating the default configuration to include a reduced list of the most-used toolsets. Consolidating pull request tools into fewer, more powerful tools.

Source: [GitHub MCP Server now supports GitHub Projects and more](https://github.blog/changelog/2025-10-14-github-mcp-server-now-supports-github-projects-and-more/) (2025-10-14). 2026-01-28 changelog on Projects:

> Previously, the Projects toolset … used a significant portion of the context window for the tools list. As a result, we’ve reduced token usage by around 23,000 tokens (50%).

Source: GitHub Changelog search snippet for [2026-01-28](https://github.blog/changelog/2026-01-28-github-mcp-server-new-projects-tools-oauth-scope-filtering-and-new-features/). Treat the 23,000-token figure as high if you re-open that page; this pass used the changelog listing.

Docker MCP registry issue, 2026-03-30. High.

> it is probably a good idea to wrap functions of an mcp within an endpoint so that it doesn't expose the agent to too many tools at once. this addresses a common challenge in large integrations like notion and github, which can easily exceed 60 tools and overwhelm the host context.

Source: [docker/mcp-registry#2101](https://github.com/docker/mcp-registry/issues/2101) (opened 2026-03-30). Comment the same day:

> This is the right architectural instinct — GitHub MCP Server shipped 108 tools and agents struggled because LLMs handle ~20 tools well, not 100+.

Source: yifanyifan897645 on [docker/mcp-registry#2101](https://github.com/docker/mcp-registry/issues/2101) (2026-03-30). The "108 tools" figure is a commenter's count, not GitHub's changelog. Confidence: medium.

Hacker News, ~2026-03 (thread on Chrome DevTools MCP). High.

> A typical multi-server setup (GitHub, Slack, Sentry, Grafana, Splunk) consumes ~55K tokens in definitions before Claude does any work. Tool selection accuracy also degrades past 30-50 tools.

Source: [flash_us0101](https://news.ycombinator.com/item?id=47395242), commenting on [mmaunder: "Yes. CLI. Always CLI. Never MCP. Ever."](https://news.ycombinator.com/item?id=47392011). The 55K figure matches Anthropic's 2025-11-24 write-up.

**Implication for Lockstep.** Do not emit one tool per OpenAPI operation. Emit a curated toolset, plus resource-level compound tools, plus a search or skill pack. Measure tool-selection on a task set. The GitHub changelog is the existence proof that even official MCP servers have to walk this back after shipping the naive catalog.

---

## 6. CLI wrappers

**Claim.** A CLI that is `curl` with a logo is not a product. Agents and humans both want resource commands, `--json`, auth in the keyring, and help that does not dump the entire spec. Vendors now sell "not a thin wrapper" as the differentiator, which means the thin wrapper is the default people already have.

**Evidence.**

Fern product post, July 2026. Medium (vendor). Useful because they name the failure mode.

> A command that only builds and sends an HTTP request is a thin wrapper around `curl`. The difference between a toy generator and a production one is how much of the surrounding client behavior it generates alongside the commands.

Source: [What is an API CLI generator?](https://buildwithfern.com/post/what-is-an-api-cli-generator) (July 2026).

Fern again, June 2026:

> The generation process … produces a Rust binary instead of a thin wrapper around raw HTTP calls.

Source: [How to generate a CLI from your OpenAPI spec](https://buildwithfern.com/post/generate-cli-from-openapi-spec) (June 2026).

Bartolo README, retrieved 2026-08-20. High as a statement of design intent.

> It is designed for teams that want more than a thin REST wrapper. The generated CLIs are readable for humans, stable for agents, and practical to ship inside real product workflows.

Source: [orq-ai/bartolo](https://github.com/orq-ai/bartolo).

Stripe, 2026-06-15, already cited: v2 preview support in the CLI "was shut down entirely because the maintenance burden was too high." That is drift plus wrapper cost in one sentence.

Hacker News, 2026-02-28 article discussion. High.

> MCPs (especially remote MCPs) are like a black box API … CLI tools on the other hand are like precision instruments. … I tell the agent to never load large JSON, CSV or Parquet files into context -- instead, introspect them intelligently by sampling the data with said CLI tools.

Source: [wenc](https://news.ycombinator.com/item?id=47209977) on [When does MCP make sense vs CLI?](https://news.ycombinator.com/item?id=47208398) (article dated 2026-02-28).

Same commenter, later:

> CLI tools are deterministic and transparent that way. (unlike MCPs which are black boxes)

Source: [wenc](https://news.ycombinator.com/item?id=47210776).

Show HN: cli-use, retrieved 2026-08-20. High as the author's stated reason for building the tool.

> MCP is useful, but using it through agents has overhead: every session pays schema discovery cost every call carries JSON-RPC framing responses are often verbose JSON when the useful output is just a line or two

Source: [Show HN: CLI-use](https://news.ycombinator.com/item?id=47854957).

**Implication for Lockstep.** The CLI is a first-class surface, not a generated afterthought. Resource verbs, `--json` / `--jsonl`, stable exit codes, and skill packs beat a path dump. Agents already prefer `jq` and `duckdb` over dumping payloads into context. A good API CLI should compose the same way.

---

## 7. Agent API consumption

**Claim.** Agents are now a first-class API consumer. They do not read your pretty docs site the way a human does. They pay for every tool schema. They fail when tools overlap. They succeed when they can discover a small surface, call it, and parse deterministic output. Raw OpenAPI in the prompt is a weak interface.

**Evidence.**

Anthropic, 2025-11-24, already cited: 55K to 134K tokens of tool definitions before the user speaks; Tool Search cut a measured setup from ~77K to ~8.7K tokens and lifted Opus 4 MCP eval accuracy from 49% to 74%.

Speakeasy, retrieved 2026-08-20: "LLM performance starts to drop significantly when an MCP server has 30-40 tools."

Hacker News, 2026-02-28, already cited: agents using CLI + `jq` / DuckDB outperform dumping data into MCP context.

HN, ~2026-03:

> CLI is great when you know what command to run. MCP is great when the agent decides what to run - it discovers tools without you scripting the interaction. The real problem isn't MCP vs CLI, it's that MCP originally loaded every tool definition into context upfront.

Source: [flash_us0101](https://news.ycombinator.com/item?id=47395242).

A later comment in that thread:

> The problem with MCP is that you are paying the price in token usage, even if you are not using the MCP server. Why would anybody want that? And no, the tool search function recently introduced by Anthropic does not completely solve this problem.

Source: [cheema33](https://news.ycombinator.com/item?id=47392361).

cli-use author, same Show HN, on agent ergonomics:

> Every add also emits a SKILL.md plus an AGENTS.md pointer, so agents working in a repo can discover and use the CLI automatically. … token savings were around 60–80%, mostly by removing schema overhead and verbose request / response framing.

Source: [Show HN: CLI-use](https://news.ycombinator.com/item?id=47854957). The 60–80% figure is the author's benchmark on `@modelcontextprotocol/server-filesystem` (14 tools). Confidence: medium (author-measured, not third-party replicated).

GitHub Changelog, 2025-10-29, on server instructions as agent UX:

> Server instructions are a feature of the Model Context Protocol specification which acts like a system prompt that guides the model in effectively using an MCP server. They’re especially useful for things like respecting tool interdependence ("always use tool A before tool B")

Source: [GitHub changelog, 2025-10-29](https://github.blog/changelog/2025-10-29-github-mcp-server-now-comes-with-server-instructions-better-tools-and-more/).

**Implication for Lockstep.** Ship three agent paths and test them: curated MCP, CLI + `--json` + skill packs, and a short `AGENTS.md`. Do not claim MCP is the only agent surface. The evidence says agents already vote with CLI tools when the catalog is large.

---

## Cross-cutting pattern

| Pain | Who already pays | What they still cannot buy |
| --- | --- | --- |
| SDK drift | Stripe-scale internal pipelines; Speakeasy / Fern regeneration | Same behavioral suite across languages, with a PR on the liar |
| Generated-client hate | Commercial generators; hand-rolled clients | Idiomatic output that still tracks the API |
| OpenAPI lies | oasdiff, APIContext, Etch, Accord, Directus spec audits | HTTP as oracle, spec as input |
| Missing official SDKs | Community wrappers; raw HTTP | An official-feeling client in the missing language |
| MCP tool explosion | GitHub tool consolidation; Anthropic Tool Search; Speakeasy "less is more" | A curated MCP that is designed, not dumped |
| CLI wrappers | Fern / Bartolo / Stripe CLI investment | A product CLI that agents can script |
| Agent consumption | MCP hosts, skill packs, Tool Search | One resource model that does not fight itself |

The product that matches this table is not another OpenAPI-to-SDK button. It is a harness: one resource model, several surfaces, one conformance suite, and a repair loop.

---

## Sources not used

- Reddit: search in this pass did not return dated, quote-quality threads. Do not fill that gap with paraphrases.
- Speakeasy "less-is-more" MCP doc on GitHub fetched as an empty MDX body in this pass. The 30–40 tool claim is taken from Speakeasy's live pricing FAQ instead.
- Stainless hosted commercial status after the Anthropic acquisition (announced in industry press 2026-05-18; Stripe's 2026-06-15 post says Stainless was "recently acquired by Anthropic"). Pricing implications belong in `pricing.md`. Do not treat press recaps as Stainless first-party quotes.

## Open questions

1. How often do mid-size API companies (not Stripe) actually staff more than one SDK language? Need prospect research, not more HN.
2. Is the buyer the platform team, DevRel, or the agent-products team? Pain evidence points at all three.
3. Will Tool Search make naive MCP dumps "good enough"? Anthropic's own numbers say search helps. GitHub still consolidated tools. Both can be true.
