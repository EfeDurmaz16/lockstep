# Intercom API 2.14 → 2.16

Predicted `lockstep diff` on published OpenAPI files. Not a customer. Not observed against Intercom HTTP.

Specs fetched 2026-08-20 from [intercom/Intercom-OpenAPI](https://github.com/intercom/Intercom-OpenAPI):

- `descriptions/2.14/api.intercom.io.yaml` 150 operations, 31 resources, 230 schemas
- `descriptions/2.16/api.intercom.io.yaml` 231 operations, 42 resources, 338 schemas

| Kind | Count |
| --- | --- |
| breaking | 31 |
| warning | 4 |
| safe | 158 |

| Category | Count |
| --- | --- |
| added-operation | 81 |
| removed-operation | 0 |
| field-removed | 11 |
| field-added | 50 |
| enum-removed | 15 |
| enum-added | 22 |
| type-change | 3 |
| nullable | 5 |
| error-status-removed | 1 |
| error-status-added | 5 |

Additive: articles, audiences, snippets, data connectors, and related tag attach/detach methods. Breaking is field, enum, and type changes on existing operations, not deleted paths.

`lockstep regenerate` adds those methods to the generated SDKs. Observed impact needs an Intercom token.

Clerk 2024-10-01 → 2026-05-12 remains the pair with a real removal (`VerifySession`). Polar 2026-04 / 2026-10 is still not a change-impact pair.
