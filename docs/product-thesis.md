# What Lockstep is

Living document. 2026-08-20 night. Historical thesis scores live in `docs/product-theses/`. They are stages, not a menu.

## One sentence

Understand an API. Verify the clients you ship. Name what a spec change breaks.

## Who it is for

An API team that already ships OpenAPI and at least one published client, and can give a sandbox.

Not a team shopping for a prettier generator. Not an agent platform buyer.

## Problem

Clients lie. Specs change. The two facts are usually owned by different tools.

## Why it is difficult

OpenAPI is incomplete. Published SDKs are not shaped like generated twins. HTTP has noise. Meaningful drift is a small slice of public incidents (14% yes, 54% no on 70 unfiltered cases). A third pass added 30 filtered tickets. That batch is not the headline.

## Why now

Stainless is closed to new signups. Speakeasy sells generation and, separately, contract tests against mocks. Nobody we measured executes the package you already published against live HTTP and then names the surfaces a spec PR breaks.

## Why existing tools are insufficient

| Job | Who | Gap |
| --- | --- | --- |
| Generate SDKs | Speakeasy, Fern, OpenAPI Generator | Compile is not behavior |
| HTTP vs spec | Schemathesis, Portman, Dredd | Not HTTP vs the shipped client |
| Spec vs spec | oasdiff, Bump | No SDK / CLI / scenario hit list |

## What Lockstep generates

TypeScript, Python, Go, CLI, MCP (≤15 tools), docs, skill files. Thin, typed where it matters. Not Stripe-grade.

## What Lockstep verifies

The same scenario through live HTTP and the clients we execute. Published first. Generated only if asked.

## What Lockstep understands

An IR: resources, operations, schemas, auth, nullability, enums, required fields, pagination query names, error statuses, deprecation.

It understands reference-server SSE. It does not understand live third-party streams, webhooks, or undocumented paths.

## What happens when an API changes

```text
lockstep diff v1.yaml v2.yaml --scenarios scenarios.yaml
```

Harbor 2026-08 → 2026-09: 3 breaking, 2 safe.

email nullable, cancelled removed, country required. Each row names sdk.ts, sdk.py, CLI, MCP, and the Harbor scenarios.

## What is open source

The compiler, the harness, the diff, the Harbor reference, the honesty about misses.

## What is paid

A conformance audit on your API and your clients. List $5,000. First one can be cheaper to get a sandbox.

Not sold: $22k kit, retainer, hosted control plane, MCP cloud.

## Why someone would pay

Unproven. The only paid-shaped artifact that exists is the Harbor audit folder. A real company has not given us a sandbox.

## Combination we are building

One compiler loop: model, generate, verify, evolve. Historical labels A/C/F/D are stages of that loop. E is parked. H is a diagram, not a company.

Longer why the decisions hold, including the “they can audit internally” objection: `docs/why-these-decisions.md`.
