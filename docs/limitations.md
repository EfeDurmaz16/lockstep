# Limitations

Lockstep is not ready as a company product. The engine is usable on Harbor and on a few public APIs.

## What we miss

Of 70 public SDK incidents, today's harness would catch 14%. 31% are partial. 54% are misses. The list is public: `apps/web/misses.html` and `experiments/research/taxonomy.md`.

We miss undocumented paths, streaming, types-only lies, package skew we do not execute, webhooks, and languages we do not run.

## What the numbers are not

Harbor is a reference environment, not a customer.

Polar is external validation. Official TypeScript matched HTTP on 19/19 reads. That is not a Polar bug and not a customer.

GitHub 2022-11-28 → 2026-03-10 predicted 73 breaking changes. Live observe: 0 gone, 4 spec-ahead. Predicted is not observed.

## Engine limits

- Remote OpenAPI `$ref` URLs are not fetched
- Go is generated only
- Live observe GETs. It does not POST
- Official SDKs need an explicit adapter. `lockstep adapt` drafts one; a human reviews it
- Generated MCP is code mode. Harbor search+execute session is 20/20. That is not a paid-LLM bakeoff
- The npm package is private. Install is this repo, or `pnpm pack` plus `pnpm add -D` the tarball. See `docs/install.md`
- `jikanpy` 4.3.2 vs Jikan HTTP is external validation, not a customer sandbox
- Whop official TS/Python vs `GET /users/j` is external validation. Not a customer. The published docs OpenAPI is a plant-store stub
