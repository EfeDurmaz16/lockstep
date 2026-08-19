# Decisions

Dominant property, written first: **fidelity**. Every generated surface must agree with the live HTTP API and with the other surfaces. If TypeScript works and Python lies, the product failed.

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
