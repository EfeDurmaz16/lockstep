# Decisions

Dominant property, written first: **fidelity**. Every generated surface must agree with the live HTTP API and with the other surfaces. If TypeScript works and Python lies, the product failed.

## North star (2026-08-20, afternoon)

The product is conformance evidence, not another SDK generator.

Given a company's real API and existing developer surfaces, find concrete places where those surfaces disagree with live HTTP, explain why, and produce an executable regression suite.

SDK, CLI, MCP, docs, and generation are supporting machinery.

Rejected this phase: hosted control plane, accounts, billing, dashboards.

## Wedge (revised)

Do not sell "TypeScript + MCP + harness." That is a Speakeasy sentence.

Sell the $5k API/client conformance audit. $22k is not for sale until a real customer asks for remediations and CI after a live suite is green.

## Competing theses (2026-08-20, night)

The $5k audit is still the only offer we can sell. The technical product is larger.

Scored theses live in `docs/product-theses/`. Winner this pass: **A + C + F** (conformance + change impact + published-client certification). Generation (D) is machinery. Agent-native (E) stays parked. A public Lockstep API (H) is refused until a second real caller exists.

`lockstep diff` is the evolve step. Harbor 2026-08 → 2026-09: 3 breaking, 2 safe. Spec we wrote.

## One sandbox (2026-08-20, evening)

The phase goal is one real API team, one sandbox, one published-client audit.

Do not reopen the thesis. Do not add languages. Do not add MCP features. Do not treat Harbor as a customer.

Languages frozen: TypeScript and Python execution. Go remains a generated output only. No Java, Ruby, Kotlin, Swift, Elixir, Zig unless a paying customer requires one.

Secret handling: tokens live in the environment. Written reports, traces, HTML, and copied scenarios are redacted before they hit disk.

Customer audits compare published clients to HTTP. `includeGenerated` is false unless they ask to compare Lockstep-generated twins.

After three real audits, productize only the steps we repeated three times.

## Harbor

Harbor is the reference environment. It is labeled as such. It is not a customer logo.

## Stack

The authority is the harness, not the generator language. OpenAPI parsers, the MCP SDK, the website, and the TypeScript client live in one toolchain. That chose TypeScript for the compiler. Python and later Go are *outputs*, not the compiler.

Rejected: a Rust compiler first. Correctness is proven by comparing normalized observations to HTTP, not by the generator's memory safety. A Rust rewrite is allowed only if generation time or IR size becomes the bottleneck.

Rejected: OpenAPI as the execution model. OpenAPI is input. The IR is ours.

## Shape

Hybrid studio, not a Speakeasy clone.

- Sell a kit plus a retainer.
- Keep the harness generic from customer one.
- Do not compete on docs taste, Postman workspaces, or 50 languages.

Positioning: **One API. Every surface. One conformance suite.**

Name: keep **Lockstep**.

## Smallest product that is real

1. Ingest OpenAPI 3 into IR.
2. Generate TypeScript SDK, Python SDK, CLI, MCP, docs, skill pack.
3. Run the same scenarios through HTTP, TS, Python, CLI.
4. Detect an injected Python lie. Patch. Rerun.
5. A website that shows that report, not a fake metric.

## Surfaces

CLI is resource-oriented: `lockstep <resource> <verb>`. JSON and JSONL are first-class.

MCP is not one tool per endpoint. Group by job. Cap a static server at about 15 tools.

## Pricing (from sourced analogues, 2026-08-20)

- Audit: $5k
- Wedge kit (TS + MCP + harness): $22k
- Full kit (+ CLI + second language): $42k
- Retainer: $6k–$8k / month

## Rejected

- Hosted AI control plane (Gram already sits there).
- Fabricated testimonials.
- Competing with Mintlify on docs.
- Treating Stainless as a live vendor. New signups closed 2026-05-18.
