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

## Rates (after S1 and S2)

Inventory is `features.json`. Failure rates use the S2 generator column unless marked any-fail. n is the axis present/absent count.

| Axis | Present any-fail | Present generator | Absent any-fail | Absent generator |
| --- | --- | --- | --- | --- |
| oneof_anyof_response | 16/28 (57%) | 11/28 (39%) | 4/23 (17%) | 3/23 (13%) |
| allof_depth_gt2 | 2/3 (67%) | 2/3 (67%) | 18/48 (38%) | 12/48 (25%) |
| multi_security | 14/36 (39%) | 10/36 (28%) | 6/15 (40%) | 4/15 (27%) |
| multipart_form | 11/30 (37%) | 8/30 (27%) | 9/21 (43%) | 6/21 (29%) |
| webhooks_callbacks | 3/5 (60%) | 1/5 (20%) | 17/46 (37%) | 13/46 (28%) |
| recursive_ref | 12/23 (52%) | 8/23 (35%) | 8/28 (29%) | 6/28 (21%) |
| vendor_extension_semantics | 3/6 (50%) | 2/6 (33%) | 17/45 (38%) | 12/45 (27%) |
| status_varies | 8/22 (36%) | 6/22 (27%) | 12/29 (41%) | 8/29 (28%) |
| param_style | 10/20 (50%) | 7/20 (35%) | 10/31 (32%) | 7/31 (23%) |

| Size band | Any-fail | Generator |
| --- | --- | --- |
| 101-300 | 8/26 (31%) | 3/26 (12%) |
| 301-600 | 5/13 (38%) | 5/13 (38%) |
| 601+ | 7/12 (58%) | 6/12 (50%) |

`allof_depth_gt2` present n=3. `webhooks_callbacks` present n=5. `vendor_extension_semantics` present n=6. Those three are too small to trust.

## Verdict

Features explain the product misses better than size, with a caveat. The largest generator cluster (11 of 14) is one TypeScript emission rule for union-typed named types. The closest declared axis is `oneof_anyof_response`: generator fail 11/28 when present vs 3/23 when absent. Size 601+ is 6/12 generator-fail vs 3/26 in 101-300, but posthog (1945, oneOf present), gitlab (1752), and kubernetes (1190) passed, so size is not sufficient. digitalocean-split failed the same emission rule with the response-oneOf axis absent, because the declared axis is responses and the defect is often a request or param type. We did not add a request-body axis after seeing that. n=51 is small enough that the 601+ 6/12 cell can be an accident.
