# Kill thesis: Lockstep should not exist

Written 2026-08-20. The case against first. Rebuttal only uses evidence this repo actually has.

## The case

Lockstep is a compiler plus a conformance harness. The pitch: OpenAPI in, many surfaces out, HTTP as oracle, the language that lies fails CI.

That product is either already sold, or it solves a problem the current code cannot see, or the proof is a toy. All three can be true.

---

## Sourced reasons to stop

### 1. The kit is already for sale

Speakeasy already generates SDKs, CLIs, MCP servers, and contract tests. Fern (Postman, 2026-01-08) generates nine languages plus unit, mock, and integration tests. WorkOS's post-Stainless guide treats Speakeasy as the default replacement.

Sources: `docs/research/competitors.md` (fetched 2026-08-20); [Speakeasy create-client-sdks](https://www.speakeasy.com/docs/sdks/create-client-sdks); [Speakeasy SDK contract testing](https://www.speakeasy.com/docs/sdks/sdk-contract-testing); [Fern SDKs](https://buildwithfern.com/sdks); [WorkOS Stainless alternatives](https://workos.com/blog/stainless-alternatives).

A studio that emits thin `fetch` / `urllib` wrappers is not a reason to exist next to those vendors. `experiments/gap.md` already says the generated clients are not Stripe-grade.

### 2. Spec vs HTTP is already a product

Portman, Dredd, and Schemathesis test HTTP against a spec. APIContext published a 2024-08-01 study: almost 30% of published APIs did not match operational use; 75% had a nonconformant endpoint.

Sources: `docs/EVIDENCE.md`; [API Drift white paper](https://apicontext.com/resources/api-drift-white-paper).

oasdiff diffs two specs. Static scanners (including new "SDKDrift" CLIs) diff a spec against generated source. None of that requires Lockstep.

If the job is "the spec is a lie," buyers can buy APIContext or run Schemathesis. They do not need a new IR.

### 3. The wild incidents are mostly invisible to this harness

`wild-drift.md` scored 16 public incidents against `src/harness.ts`.

**Yes: 1. Partial: 3. No: 12.**

Directus missing paths: no, because the spec is the input. stripe-go months without v2 methods: no Go surface. Stripe CLI v2 shutdown: CLI not executed. Stripe CLI vs Stripe.net API versions: webhooks and .NET. OpenAI `logprobs`: streaming. OpenAI `ActionSearchSource`: types only. Octokit package skew: compile-time. Plaid / Simplisafe / Kiota: ergonomics.

The one clean Yes is OpenAPI Generator Python dying inside urllib3. That is "the client throws." Any integration test would catch it. You do not need a cross-language oracle.

The expanded set is 70 unfiltered (14% yes, 54% no) plus 30 filtered throw/serialize tickets (wd-071..100). Those extra Yes rows still fire only if that generator's output is the input. They do not rescue the miss list. Directus, stripe-go, OpenAI streams, and Octokit skew remain No.

A product that misses the incidents it cites in `docs/research/pain.md` is a brochure.

### 4. HTTP-as-oracle still inherits the spec's blind spots

`runHttp` only calls operations that exist on the IR. The IR comes from OpenAPI (`DECISIONS.md`: OpenAPI is input). Undocumented live paths never run. Extra live fields stay in both HTTP and the thin clients, so compare passes. Status 204 vs documented 200 is not compared.

Directus #27700 is the existence proof. A first-party team found the gaps by reading controllers, not by generating SDKs.

### 5. Code-first teams do not have this problem

HN on the Moonwalk thread and the March 2026 Ask HN (`item?id=47245103`): generate the spec from the server, or generate the server from the spec. FastAPI, tsoa, Nest, and protobuf stacks already pick one artifact. Stripe's 2026-06-15 post is about **building that pipeline internally**, then converging on OpenAPI.

Lockstep assumes a separate OpenAPI file and several published clients. Many mid-size APIs have TypeScript or Python only. `docs/research/pain.md` lists that staffing question as open. We have no count of companies that ship two official SDKs and still lack tests.

### 6. Generated-client hate is not a JSON-diff problem

HN 2023-05-31 (mbell): generated clients "just straight up don't compile." HN 2020-02-21: Python generator is "horrific." HN 2021-09-16 (Plaid): users hate verbose enums; Plaid kept the generator because maintainers like it. Simplisafe #22892 (2026-02-03): they walked away over `_delete` and duplicate names.

Buyers who hate generators want idiomatic hand-written clients, or Speakeasy/Fern taste. They do not want another Mustache-adjacent wrapper plus a body compare. Lockstep does not measure idiomatic output.

### 7. The category just consolidated

Stainless closed new signups around 2026-05-18 (Anthropic acquisition). Stripe's 2026-06-15 post names that acquisition. The remaining commercial slot is Speakeasy / Fern / liblab.

A new codegen company entering after the category prize was acquired is late. A studio charging kit prices (`DECISIONS.md`: $22k / $42k, retainer $6k–$8k) against Speakeasy's reported ~$720/month per language (`competitors.md`, medium confidence, not on the official page) has to win on proof. See section 8.

### 8. The proof we have is a toy

`experiments/gap.md` and `docs/REPORT.md`, both 2026-08-20:

- Corpus is 3 specs: Widget, PayPal Orders, Adyen Checkout. GitHub and Cloudflare are URL-only.
- One injected Python lie: `email = None`. Detected. Cause string is real.
- No live third-party HTTP. No sandbox credentials.
- CLI and MCP are files. No process tests. No MCP session.
- No Go. No mutation lab beyond that one hardcoded lie.
- Website does not show a multi-API report.
- Prices are analogues, not measured delivery.

That is not a product people pay $22k for. It is a fixture.

### 9. Stripe does not need this, and they are the best customer story

The Stripe blog is the strongest "surfaces drift" quote in `pain.md`. It is also the kill: they already run an internal OpenAPI pipeline, variant/phase/version artifacts, lint in PR, and snapshot-to-SDK release. They shut down CLI v2 because **they** could not afford a second generator, then they unified the spec.

A company at that scale builds the pipeline. A company below that scale often has one language and a docs site. The wedge in between (Attio, Calendly, Buttondown in `docs/gtm/`) is a list of docs URLs, not inspected OpenAPI or measured SDK lag (`gap.md`).

### 10. Agents are a different product

MCP tool-count evidence (Anthropic 2025-11-24, GitHub changelog 2025-10-29, Speakeasy FAQ) is real. It argues for curated tools, not for JSON-body compare across SDKs. Gram, Mintlify, and GitHub are already walking that back. Lockstep caps tools at 15 (`AGENTS.md`) and does not run an agent bakeoff (`gap.md`).

Selling "agent-ready" on a tool list we have not executed is the same overclaim as selling "conformance" on Widget.

---

## Rebuttal (only what we have)

Keep this short. Do not promote the thesis with hope.

**We can detect one class of lie.** `test/conformance.test.ts` starts a real Widget HTTP server. It runs HTTP, TypeScript, and Python. A clean Python client matches HTTP. A Python client that nulls `email` fails with `email: expected string, observed null`. That is not a screenshot. `docs/EVIDENCE.md` marks it high confidence. Repair is regenerate without `--python-lie`.

**We can parse more than the fixture.** PayPal Orders (9 operations) and Adyen Checkout (28 operations) parse into IR. That is in `test/corpus.test.ts` and `docs/REPORT.md`. Parse is not conformance. We have not hit PayPal or Adyen HTTP.

**The named hole in the competitor table is still empty.** Portman, Dredd, and Schemathesis compare HTTP to a spec, often with mocks. Speakeasy contract tests are beta, success-only, Enterprise add-on, default mock server (`competitors.md`). Nobody we cited publishes "TypeScript, Python, and live HTTP returned the same JSON." That sentence is the product. We have shown it once, on an API we wrote.

**Stainless is closed to new signups.** That is timing, not demand. It does not mean anyone will buy Lockstep.

That is the whole rebuttal. One widget lie plus three parsed specs is weak. It is not a reason to charge $22k. It is a reason to keep the harness idea on a real public API before treating the company as real.

---

## Verdict

Stop treating Lockstep as a company. Treat it as a property: **same scenario, live HTTP, two clients, JSON equal**.

Ship that property on one public API we do not own, with a stale or lying client we did not inject by flag. Until then the kill thesis stands.

What would retire this file:

1. A failing report on a third-party API (not Widget) with a URL and a reproduce script.
2. At least one wild incident from `wild-drift.md` that the harness actually catches without a special case.
3. CLI or MCP on the same scenario, or an honest "we do not do those yet" removed from the pitch.

Until those exist, do not pitch Directus, Stripe, or OpenAI as problems we solve. The notes say we would have missed them.

## Update 2026-08-20 afternoon

Harbor is a published-client before/after on an API we wrote. That retires the "only Widget email" line. It does not retire the file. The failing report is still not on a third-party API.
