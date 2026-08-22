# Family 2 structural diff

Picker: first alphabetical resource, 30 resource lines plus 30 error lines, anonymized. Same path as K14/S7/C6. No conclusions.

## openai

- generator: Stainless
- spec: experiments/corpus/snapshots/openai.yaml
- first resource: admin-api-keys
- vendor file: experiments/dx-score/vendor/node_modules/openai/resources/admin/organization/admin-api-keys.d.ts
- error file: experiments/dx-score/vendor/node_modules/openai/core/error.d.ts
- resource fallback: no
- category lines ours 30/30, theirs 30/30

| Dimension | Theirs | Ours | Difference |
| --- | --- | --- | --- |
| lines per method, doc/code | 12.0 lines/method (2 methods); doc/code 9.00 | 6.0 lines/method (4 methods); doc/code 2.33 | 12.0 lines/method (2 methods); doc/code 9.00 vs 6.0 lines/method (4 methods); doc/code 2.33 |
| parameter objects | named exported identifiers | named exported identifiers | same |
| exported types per resource module | 1 | 0 | 1 vs 0 |
| method overloads | none | none | same |
| method order | matches neither (create, retrieve) | matches spec (list, create, get, delete) | matches neither (create, retrieve) vs matches spec (list, create, get, delete) |
| return type | wrapper | named | wrapper vs named |
| first ten lines | class, comment, comment, comment, comment, comment, comment, comment, comment, comment | class, comment, comment, comment, comment, comment, comment, code, comment, comment | class, comment, comment, comment, comment, comment, comment, comment, comment, comment vs class, comment, comment, comment, comment, comment, comment, code, comment, comment |
| blank-line rhythm | median 0 blank lines between methods | median 0 blank lines between methods | same |
| identifier casing and length | camel 35, pascal 18, snake 1, other 0; mean length 7.6 (n=54) | camel 51, pascal 25, snake 5, other 0; mean length 7.7 (n=81) | camel 35, pascal 18, snake 1, other 0; mean length 7.6 (n=54) vs camel 51, pascal 25, snake 5, other 0; mean length 7.7 (n=81) |
| resource composition | subclass | property | subclass vs property |
| errors referenced from the resource | no | no | same |
| comment density | 27 comment / 3 code (ratio 9.00); 0 restating, 2 fact-adding | 21 comment / 9 code (ratio 2.33); 2 restating, 2 fact-adding | 27 comment / 3 code (ratio 9.00); 0 restating, 2 fact-adding vs 21 comment / 9 code (ratio 2.33); 2 restating, 2 fact-adding |

## cloudflare

- generator: Stainless
- spec: experiments/benchmark/specs/cloudflare.spec
- first resource: access-application-scoped-policies
- vendor file: experiments/dx-score/vendor/node_modules/cloudflare/resources/alerting/policies.d.ts
- error file: experiments/dx-score/vendor/node_modules/cloudflare/core/error.d.ts
- resource fallback: no
- category lines ours 30/30, theirs 26/30

| Dimension | Theirs | Ours | Difference |
| --- | --- | --- | --- |
| lines per method, doc/code | 0 methods; 9 comment / 17 code | 7.3 lines/method (4 methods); doc/code 5.00 | 0 methods; 9 comment / 17 code vs 7.3 lines/method (4 methods); doc/code 5.00 |
| parameter objects | no methods | no parameter object | no methods vs no parameter object |
| exported types per resource module | 4 | 0 | 4 vs 0 |
| method overloads | none | none | same |
| method order | no methods in excerpt | matches CRUD (list, get, update, delete) | no methods in excerpt vs matches CRUD (list, get, update, delete) |
| return type | no methods | named 3, unknown 1 | no methods vs named 3, unknown 1 |
| first ten lines | class, code, type, type, code, code, code, code, type, type | class, comment, comment, comment, comment, comment, comment, code, comment, comment | class, code, type, type, code, code, code, code, type, type vs class, comment, comment, comment, comment, comment, comment, code, comment, comment |
| blank-line rhythm | no methods | median 0 blank lines between methods | no methods vs median 0 blank lines between methods |
| identifier casing and length | camel 12, pascal 22, snake 0, other 0; mean length 6.9 (n=34) | camel 62, pascal 30, snake 27, other 0; mean length 7.9 (n=119) | camel 12, pascal 22, snake 0, other 0; mean length 6.9 (n=34) vs camel 62, pascal 30, snake 27, other 0; mean length 7.9 (n=119) |
| resource composition | subclass | property | subclass vs property |
| errors referenced from the resource | no | no | same |
| comment density | 9 comment / 17 code (ratio 0.53); 0 restating, 0 fact-adding | 25 comment / 5 code (ratio 5.00); 4 restating, 0 fact-adding | 9 comment / 17 code (ratio 0.53); 0 restating, 0 fact-adding vs 25 comment / 5 code (ratio 5.00); 4 restating, 0 fact-adding |

## anthropic

- generator: Stainless
- spec: experiments/benchmark/specs/anthropic.spec
- first resource: ack-beta-true
- vendor file: experiments/dx-score/vendor/node_modules/@anthropic-ai/sdk/resources/beta.d.mts
- error file: experiments/dx-score/vendor/node_modules/@anthropic-ai/sdk/core/error.d.ts
- resource fallback: yes
- category lines ours 12/30, theirs 1/30

| Dimension | Theirs | Ours | Difference |
| --- | --- | --- | --- |
| lines per method, doc/code | 0 methods; 0 comment / 1 code | 7.0 lines/method (1 methods); doc/code 0.83 | 0 methods; 0 comment / 1 code vs 7.0 lines/method (1 methods); doc/code 0.83 |
| parameter objects | no methods | no parameter object | no methods vs no parameter object |
| exported types per resource module | 0 | 0 | same |
| method overloads | none | none | same |
| method order | no methods in excerpt | matches neither (ackBetaTrue) | no methods in excerpt vs matches neither (ackBetaTrue) |
| return type | no methods | named | no methods vs named |
| first ten lines | import, blank, class, code, class, comment, code, comment, code, comment | class, comment, comment, comment, comment, comment, code, code, blank, code | import, blank, class, code, class, comment, code, comment, code, comment vs class, comment, comment, comment, comment, comment, code, code, blank, code |
| blank-line rhythm | no methods | median 1 blank line between methods | no methods vs median 1 blank line between methods |
| identifier casing and length | camel 3, pascal 0, snake 0, other 0; mean length 4.0 (n=3) | camel 30, pascal 9, snake 8, other 0; mean length 8.1 (n=47) | camel 3, pascal 0, snake 0, other 0; mean length 4.0 (n=3) vs camel 30, pascal 9, snake 8, other 0; mean length 8.1 (n=47) |
| resource composition | reexport | property | reexport vs property |
| errors referenced from the resource | no | no | same |
| comment density | 0 comment / 1 code (ratio 0.00); 0 restating, 0 fact-adding | 5 comment / 6 code (ratio 0.83); 1 restating, 0 fact-adding | 0 comment / 1 code (ratio 0.00); 0 restating, 0 fact-adding vs 5 comment / 6 code (ratio 0.83); 1 restating, 0 fact-adding |

## polar

- generator: Speakeasy
- spec: experiments/benchmark/specs/polar.spec
- first resource: benefit-grants
- vendor file: experiments/dx-score/vendor/node_modules/@polar-sh/sdk/dist/commonjs/models/components/benefitgrant.d.ts
- error file: experiments/dx-score/vendor/node_modules/@polar-sh/sdk/dist/commonjs/models/errors/alreadyactivesubscriptionerror.d.ts
- resource fallback: no
- category lines ours 30/30, theirs 30/16

| Dimension | Theirs | Ours | Difference |
| --- | --- | --- | --- |
| lines per method, doc/code | 0 methods; 22 comment / 8 code | 8.3 lines/method (3 methods); doc/code 1.90 | 0 methods; 22 comment / 8 code vs 8.3 lines/method (3 methods); doc/code 1.90 |
| parameter objects | no methods | named exported identifiers | no methods vs named exported identifiers |
| exported types per resource module | 1 | 0 | 1 vs 0 |
| method overloads | none | none | same |
| method order | no methods in excerpt | matches spec (list, paginate) | no methods in excerpt vs matches spec (list, paginate) |
| return type | no methods | named | no methods vs named |
| first ten lines | type, comment, comment, comment, code, comment, comment, comment, code, comment | class, comment, comment, comment, comment, comment, comment, code, comment, comment | type, comment, comment, comment, code, comment, comment, comment, code, comment vs class, comment, comment, comment, comment, comment, comment, code, comment, comment |
| blank-line rhythm | no methods | median 0 blank lines between methods | no methods vs median 0 blank lines between methods |
| identifier casing and length | camel 57, pascal 17, snake 0, other 0; mean length 5.3 (n=74) | camel 55, pascal 25, snake 0, other 3; mean length 8.3 (n=83) | camel 57, pascal 17, snake 0, other 0; mean length 5.3 (n=74) vs camel 55, pascal 25, snake 0, other 3; mean length 8.3 (n=83) |
| resource composition | type module | property | type module vs property |
| errors referenced from the resource | no | no | same |
| comment density | 22 comment / 8 code (ratio 2.75); 0 restating, 0 fact-adding | 19 comment / 10 code (ratio 1.90); 0 restating, 3 fact-adding | 22 comment / 8 code (ratio 2.75); 0 restating, 0 fact-adding vs 19 comment / 10 code (ratio 1.90); 0 restating, 3 fact-adding |

## vercel

- generator: Speakeasy
- spec: experiments/corpus/snapshots/vercel.json
- first resource: access-groups
- vendor file: /tmp/lockstep-compare-vercel/node_modules/@vercel/sdk/esm/sdk/accessgroups.d.ts
- error file: /tmp/lockstep-compare-vercel/node_modules/@vercel/sdk/esm/models/httpclienterrors.d.ts
- resource fallback: no
- category lines ours 30/30, theirs 30/27

| Dimension | Theirs | Ours | Difference |
| --- | --- | --- | --- |
| lines per method, doc/code | 7.0 lines/method (4 methods); doc/code 5.00 | 6.5 lines/method (2 methods); doc/code 0.58 | 7.0 lines/method (4 methods); doc/code 5.00 vs 6.5 lines/method (2 methods); doc/code 0.58 |
| parameter objects | named exported identifiers | no parameter object | named exported identifiers vs no parameter object |
| exported types per resource module | 1 | 0 | 1 vs 0 |
| method overloads | none | none | same |
| method order | matches neither (readAccessGroup, updateAccessGroup, deleteAccessGroup, listAccessGroupMembers) | matches neither (get, accessGroups) | matches neither (readAccessGroup, updateAccessGroup, deleteAccessGroup, listAccessGroupMembers) vs matches neither (get, accessGroups) |
| return type | named | named | same |
| first ten lines | class, comment, comment, comment, comment, comment, comment, code, comment, comment | class, comment, comment, comment, comment, comment, code, code, code, code | class, comment, comment, comment, comment, comment, comment, code, comment, comment vs class, comment, comment, comment, comment, comment, code, code, code, code |
| blank-line rhythm | median 0 blank lines between methods | median 0 blank lines between methods | same |
| identifier casing and length | camel 52, pascal 25, snake 0, other 0; mean length 8.4 (n=77) | camel 62, pascal 35, snake 0, other 0; mean length 8.9 (n=97) | camel 52, pascal 25, snake 0, other 0; mean length 8.4 (n=77) vs camel 62, pascal 35, snake 0, other 0; mean length 8.9 (n=97) |
| resource composition | subclass | property | subclass vs property |
| errors referenced from the resource | no | no | same |
| comment density | 25 comment / 5 code (ratio 5.00); 0 restating, 4 fact-adding | 11 comment / 19 code (ratio 0.58); 2 restating, 0 fact-adding | 25 comment / 5 code (ratio 5.00); 0 restating, 4 fact-adding vs 11 comment / 19 code (ratio 0.58); 2 restating, 0 fact-adding |
