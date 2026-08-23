# Feature axes (declared before rates)

S3. Rates are filled after S1. Do not add an axis after seeing a correlation unless the change is argued here first.

Stands in for: size is a proxy for OpenAPI features. Looks wrong if one huge spec dominates an axis or the axis n is under five.

## Axes

A spec is marked present when the raw OpenAPI document has the feature. Inventory is the document, not our IR, so a dropped construct still counts.

| Id | Present when |
| --- | --- |
| oneof_anyof_response | `oneOf` or `anyOf` under a response schema |
| allof_depth_gt2 | an `allOf` chain deeper than two |
| multi_security | two or more security schemes, or operations that name different schemes |
| multipart_form | request body `multipart/form-data` or `application/x-www-form-urlencoded` |
| webhooks_callbacks | `webhooks` or `callbacks` |
| recursive_ref | a `$ref` that can reach itself |
| vendor_extension_semantics | `x-` keys on an operation or schema that name auth, pagination, or discriminator behaviour |
| status_varies | two or more 2xx responses with different schemas on one operation |
| param_style | a parameter `style` other than the OpenAPI default, or `explode: false` on a query |

No size axis is mixed into this table. Size bands are reported next to it: 101-300, 301-600, 601+.

## Verdict

Filled after S1 and S2. Sentence: which of size or features explains more, plus n, plus the caveat if neither is clear.
