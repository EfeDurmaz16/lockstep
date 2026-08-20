# wd-069 Square catalog mixed classes

Incident: https://github.com/square/square-python-sdk/issues/149

`catalog.list` returns more than one generated class. A client that first-matches the `oneOf` (openapi-generator / Stainless style when the discriminator is ignored) keeps only the first variant's fields.

Lockstep now models `oneOf` + `discriminator` on the IR. `validateValue` picks the mapped variant. A first-match liar against the catalog fixture drops `path` on `CATEGORY` rows or `variation` on `ITEM` rows. Live HTTP from the reference server keeps them. `compare` fails.

Repro: `test/discriminator.test.ts` ("catches a first-match catalog lie against live HTTP"). Spec: `test/fixtures/catalog-union.yaml`.

This is the class of lie, not a live Square token run.
