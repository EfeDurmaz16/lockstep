# DigitalOcean multi-file OpenAPI

Date: 2026-08-20. Not a customer. No DigitalOcean token used.

## Hypothesis

The public DigitalOcean spec is a `$ref` tree. Thin parse of the root file alone should drop query fields and schemas. Local sibling inlining should restore them.

## Method

Fetched [digitalocean/openapi](https://github.com/digitalocean/openapi) `specification/` (gitignored snapshot). Parsed `DigitalOcean-public.v2.yaml` two ways: source id `digitalocean` (no files) vs the real file path (bundle).

## Result

| Parse | Operations | Resources | Example |
| --- | ---: | ---: | --- |
| Thin | 659 | 4 | `/v2/1-clicks` query none, success `any` |
| Bundled | 659 | 55 | `/v2/1-clicks` query `type`, success object `1_clicks` |

This is the same class of bug Open Food Facts exposed, on a 659-operation spec.

`lockstep generate` via `dist` then failed TypeScript compile: the SDK template emitted `replace(//$, "")` because `/\/$/` inside a JS template literal is eaten by `tsc`. Tests import `src` and hid it. Fixed by stripping a trailing slash with `endsWith` / `slice`.

After the fix, generated DigitalOcean `sdk.ts` typechecks.

## Decision

Keep sibling `$ref` inlining. Do not fetch remote `$ref` URLs. Do not treat DigitalOcean as a customer or as a published-client audit.
