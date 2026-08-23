# F6 fresh-eyes notes

Law: `docs/friction-campaign-prompt.md` F6. Subagent had only published docs and one Grain OpenAPI file. Words are the subagent's. No tokens on disk.

Scratch: `/tmp/lockstep-fresh/grain`. Spec copied in as `openapi.json`. Kit in `generated/`.

## FRESH

| Class | n |
| --- | ---: |
| blocker | 1 |
| workaround | 1 |
| annoyance | 3 |
| **FRESH** | **5** |

### Blocker

`lockstep check` failed Claim 1 (SDK equals HTTP). Same findings as F5 N02: Checkout.start missing `id` / `user_id` / `status` / `created_at`, extra `ok`; ProductCatalog.addToCart missing `cart`. Claims 2 to 4 passed. Result FAIL.

Import worked. Verify did not. The subagent did not know what to change.

### Workaround

Docs said fill `api.baseUrl`. The spec has no `servers`. Inspect printed `base http://127.0.0.1`. Check still ran on a local reference server. Did not block.

### Annoyances

1. Two install stories. README is `pnpm lockstep` in this repo. `docs/install.md` is `pnpm pack` then `pnpm add -D` the tarball. The subagent packed so it would not init inside the compiler tree.
2. `run` is in `lockstep help`, not in `docs/cli.md`. Ignored. Stuck to init / generate / check.
3. Kit README says `pnpm add ./`. That is true inside `generated/`. From the project root the subagent used `pnpm add ./generated`.

### Did it get a working client?

Import: yes. Verify: no.

Single thing that blocked a verified client: Claim 1 on Checkout.start and ProductCatalog.addToCart.
