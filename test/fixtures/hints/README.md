# Owner-hint fixtures

Three slices of public OpenAPI documents, read by `test/graph-hints.test.ts`. Each slice keeps the
named operations whole, the root fields a loader needs, `components.securitySchemes`, and every
component a kept operation reaches through a local `$ref`. Every `x-` key is kept as written, with
one exception: `x-oaiMeta` is reduced to its `name` and `group`. To stay under 60 KB, `description`
and `summary` text past a length cap is cut and ends in `...`, and `example` and `examples` are
dropped. `info.x-lockstep-slice-of` names the source document's title.

| File | Source | Pin | Kept for |
|---|---|---|---|
| `cloudflare-slice.json` | `https://raw.githubusercontent.com/cloudflare/api-schemas/9ee25e37bbad5b1cb5424d50a5ffbf7a32e9f630/openapi.json` (BSD-3-Clause) | commit `9ee25e37`, sha256 `071b61ed...136c` (corpus gate pin) | Fern: `x-fern-sdk-group-name` (dotted nesting), `x-fern-sdk-method-name`, `x-fern-pagination` (2 of 2 in the spec), `x-fern-type-name`; operation-level `x-stainless-deprecation-message` and `x-stainless-skip`; one operation with no Fern names |
| `polar-slice.json` | `https://api.polar.sh/openapi.json` | sha256 `eee631e0...c3c1`, fetched 2026-11-18. The corpus gate pin was `83b54674...` until 2026-12-01, when those bytes were lost to a cache purge and the pin moved to the upstream document of that day (`d1c9af42...`); this slice is from neither pinned document | Speakeasy: `x-speakeasy-group` (dotted nesting), `x-speakeasy-name-override`, `x-speakeasy-pagination` with a `numPages` terminal |
| `openai-slice.json` | `https://raw.githubusercontent.com/openai/openai-openapi/dad66a4c35133e775c4d01d2ffe9151a737ff8fc/openapi.yaml` (MIT) | commit `dad66a4c`, sha256 `1851156d...8baa` (corpus gate pin) | A Stainless-built API: no operation-level names in the spec; `x-stainless-const`, `x-stainless-param` and `x-stainless-empty-object` on schemas |
