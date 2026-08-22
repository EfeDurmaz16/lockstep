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
| lines per method, doc/code | 12.0 lines/method (2 methods); doc/code 9.00 | 9.0 lines/method (3 methods); doc/code 3.29 | 12.0 lines/method (2 methods); doc/code 9.00 vs 9.0 lines/method (3 methods); doc/code 3.29 |
| parameter objects | named exported identifiers | inline types | named exported identifiers vs inline types |
| exported types per resource module | 1 | 0 | 1 vs 0 |
| method overloads | none | none | same |
| method order | matches neither (create, retrieve) | matches spec (list, create, get) | matches neither (create, retrieve) vs matches spec (list, create, get) |
| return type | wrapper | named | wrapper vs named |
| first ten lines | class, comment, comment, comment, comment, comment, comment, comment, comment, comment | class, comment, comment, comment, comment, comment, comment, comment, code, comment | class, comment, comment, comment, comment, comment, comment, comment, comment, comment vs class, comment, comment, comment, comment, comment, comment, comment, code, comment |
| blank-line rhythm | median 0 blank lines between methods | median 0 blank lines between methods | same |
| identifier casing and length | camel 35, pascal 18, snake 1, other 0; mean length 7.6 (n=54) | camel 72, pascal 20, snake 6, other 0; mean length 7.0 (n=98) | camel 35, pascal 18, snake 1, other 0; mean length 7.6 (n=54) vs camel 72, pascal 20, snake 6, other 0; mean length 7.0 (n=98) |
| resource composition | subclass | property | subclass vs property |
| errors referenced from the resource | no | no | same |
| comment density | 27 comment / 3 code (ratio 9.00); 0 restating, 2 fact-adding | 23 comment / 7 code (ratio 3.29); 0 restating, 3 fact-adding | 27 comment / 3 code (ratio 9.00); 0 restating, 2 fact-adding vs 23 comment / 7 code (ratio 3.29); 0 restating, 3 fact-adding |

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
| lines per method, doc/code | 0 methods; 9 comment / 17 code | 10.0 lines/method (2 methods); doc/code 9.00 | 0 methods; 9 comment / 17 code vs 10.0 lines/method (2 methods); doc/code 9.00 |
| parameter objects | no methods | no parameter object | no methods vs no parameter object |
| exported types per resource module | 4 | 0 | 4 vs 0 |
| method overloads | none | none | same |
| method order | no methods in excerpt | matches spec and CRUD (list, get) | no methods in excerpt vs matches spec and CRUD (list, get) |
| return type | no methods | named | no methods vs named |
| first ten lines | class, code, type, type, code, code, code, code, type, type | class, comment, comment, comment, comment, comment, comment, comment, comment, comment | class, code, type, type, code, code, code, code, type, type vs class, comment, comment, comment, comment, comment, comment, comment, comment, comment |
| blank-line rhythm | no methods | median 0 blank lines between methods | no methods vs median 0 blank lines between methods |
| identifier casing and length | camel 12, pascal 22, snake 0, other 0; mean length 6.9 (n=34) | camel 101, pascal 20, snake 24, other 0; mean length 7.5 (n=145) | camel 12, pascal 22, snake 0, other 0; mean length 6.9 (n=34) vs camel 101, pascal 20, snake 24, other 0; mean length 7.5 (n=145) |
| resource composition | subclass | property | subclass vs property |
| errors referenced from the resource | no | no | same |
| comment density | 9 comment / 17 code (ratio 0.53); 0 restating, 0 fact-adding | 27 comment / 3 code (ratio 9.00); 0 restating, 2 fact-adding | 9 comment / 17 code (ratio 0.53); 0 restating, 0 fact-adding vs 27 comment / 3 code (ratio 9.00); 0 restating, 2 fact-adding |

## anthropic

- generator: Stainless
- spec: experiments/benchmark/specs/anthropic.spec
- first resource: ack-beta-true
- vendor file: experiments/dx-score/vendor/node_modules/@anthropic-ai/sdk/resources/beta.d.mts
- error file: experiments/dx-score/vendor/node_modules/@anthropic-ai/sdk/core/error.d.ts
- resource fallback: yes
- category lines ours 15/30, theirs 1/30

| Dimension | Theirs | Ours | Difference |
| --- | --- | --- | --- |
| lines per method, doc/code | 0 methods; 0 comment / 1 code | 10.0 lines/method (1 methods); doc/code 1.33 | 0 methods; 0 comment / 1 code vs 10.0 lines/method (1 methods); doc/code 1.33 |
| parameter objects | no methods | no parameter object | no methods vs no parameter object |
| exported types per resource module | 0 | 0 | same |
| method overloads | none | none | same |
| method order | no methods in excerpt | matches neither (ackBetaTrue) | no methods in excerpt vs matches neither (ackBetaTrue) |
| return type | no methods | named | no methods vs named |
| first ten lines | import, blank, class, code, class, comment, code, comment, code, comment | class, comment, comment, comment, comment, comment, comment, comment, comment, code | import, blank, class, code, class, comment, code, comment, code, comment vs class, comment, comment, comment, comment, comment, comment, comment, comment, code |
| blank-line rhythm | no methods | median 1 blank line between methods | no methods vs median 1 blank line between methods |
| identifier casing and length | camel 3, pascal 0, snake 0, other 0; mean length 4.0 (n=3) | camel 39, pascal 9, snake 10, other 1; mean length 9.1 (n=59) | camel 3, pascal 0, snake 0, other 0; mean length 4.0 (n=3) vs camel 39, pascal 9, snake 10, other 1; mean length 9.1 (n=59) |
| resource composition | reexport | property | reexport vs property |
| errors referenced from the resource | no | no | same |
| comment density | 0 comment / 1 code (ratio 0.00); 0 restating, 0 fact-adding | 8 comment / 6 code (ratio 1.33); 0 restating, 1 fact-adding | 0 comment / 1 code (ratio 0.00); 0 restating, 0 fact-adding vs 8 comment / 6 code (ratio 1.33); 0 restating, 1 fact-adding |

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
| lines per method, doc/code | 0 methods; 22 comment / 8 code | 8.7 lines/method (3 methods); doc/code 3.14 | 0 methods; 22 comment / 8 code vs 8.7 lines/method (3 methods); doc/code 3.14 |
| parameter objects | no methods | inline types | no methods vs inline types |
| exported types per resource module | 1 | 0 | 1 vs 0 |
| method overloads | none | none | same |
| method order | no methods in excerpt | matches spec (list, paginate) | no methods in excerpt vs matches spec (list, paginate) |
| return type | no methods | named | no methods vs named |
| first ten lines | type, comment, comment, comment, code, comment, comment, comment, code, comment | class, comment, comment, comment, comment, comment, comment, comment, code, comment | type, comment, comment, comment, code, comment, comment, comment, code, comment vs class, comment, comment, comment, comment, comment, comment, comment, code, comment |
| blank-line rhythm | no methods | median 0 blank lines between methods | no methods vs median 0 blank lines between methods |
| identifier casing and length | camel 57, pascal 17, snake 0, other 0; mean length 5.3 (n=74) | camel 112, pascal 32, snake 30, other 1; mean length 7.4 (n=175) | camel 57, pascal 17, snake 0, other 0; mean length 5.3 (n=74) vs camel 112, pascal 32, snake 30, other 1; mean length 7.4 (n=175) |
| resource composition | type module | property | type module vs property |
| errors referenced from the resource | no | no | same |
| comment density | 22 comment / 8 code (ratio 2.75); 0 restating, 0 fact-adding | 22 comment / 7 code (ratio 3.14); 0 restating, 3 fact-adding | 22 comment / 8 code (ratio 2.75); 0 restating, 0 fact-adding vs 22 comment / 7 code (ratio 3.14); 0 restating, 3 fact-adding |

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
| lines per method, doc/code | 7.0 lines/method (4 methods); doc/code 5.00 | 9.0 lines/method (1 methods); doc/code 1.14 | 7.0 lines/method (4 methods); doc/code 5.00 vs 9.0 lines/method (1 methods); doc/code 1.14 |
| parameter objects | named exported identifiers | no parameter object | named exported identifiers vs no parameter object |
| exported types per resource module | 1 | 0 | 1 vs 0 |
| method overloads | none | none | same |
| method order | matches neither (readAccessGroup, updateAccessGroup, deleteAccessGroup, listAccessGroupMembers) | matches neither (get) | matches neither (readAccessGroup, updateAccessGroup, deleteAccessGroup, listAccessGroupMembers) vs matches neither (get) |
| return type | named | named | same |
| first ten lines | class, comment, comment, comment, comment, comment, comment, code, comment, comment | class, comment, comment, comment, comment, comment, comment, comment, comment, code | class, comment, comment, comment, comment, comment, comment, code, comment, comment vs class, comment, comment, comment, comment, comment, comment, comment, comment, code |
| blank-line rhythm | median 0 blank lines between methods | single method block | median 0 blank lines between methods vs single method block |
| identifier casing and length | camel 52, pascal 25, snake 0, other 0; mean length 8.4 (n=77) | camel 66, pascal 29, snake 2, other 0; mean length 8.6 (n=97) | camel 52, pascal 25, snake 0, other 0; mean length 8.4 (n=77) vs camel 66, pascal 29, snake 2, other 0; mean length 8.6 (n=97) |
| resource composition | subclass | property | subclass vs property |
| errors referenced from the resource | no | no | same |
| comment density | 25 comment / 5 code (ratio 5.00); 0 restating, 4 fact-adding | 16 comment / 14 code (ratio 1.14); 0 restating, 1 fact-adding | 25 comment / 5 code (ratio 5.00); 0 restating, 4 fact-adding vs 16 comment / 14 code (ratio 1.14); 0 restating, 1 fact-adding |
