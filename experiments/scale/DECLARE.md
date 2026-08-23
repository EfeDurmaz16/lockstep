# Scale campaign declaration

Written before S1 ran. Do not edit the id list after a score.

## M3CFULL

Stands in for: the generated kit passes four claims against a reference server built from this spec.

Looks wrong if: the runner times out, the reference server cannot seed a record, or an import error in our harness is counted as a product miss.

Band: every corpus spec whose last full `generation-lab` row has `operation_count > 100`. That is 51 ids. The old 7/10 cell was the first ten of those ids in corpus-index order. This run replaces that sample. A spec that cannot be run is a result in the denominator, with the reason.

Ids: `DECLARE.json`. Local files only. No fetch. No live third-party traffic. No credentials.

Check: `runLocalCheck` with `limit: 6` and all four claims, same as the generation-lab claims path. Per-spec ceiling 15 minutes. Exhaustion is recorded, not dropped.

This run does not write `experiments/generation/results.json`.

## MCLASS

Stands in for: where the defect lives (generator, harness, or spec).

Looks wrong if: a generated syntax error is labelled harness because the first line said "import", or a reference-server seed miss is labelled generator.

Published in `CLASS.md` before any fix. The generator column is the only one that describes the product.

Harness by construction: import error, empty adapter, missing module, runner timeout, reference server that could not seed a record.

## MFEAT

Axes declared in `FEATURES.md` before any rate is computed. Stands in for: size is a proxy for OpenAPI features.

Looks wrong if: one huge spec with `oneOf` dominates the rate, or the sample on an axis is three specs.

## MCOST

Stands in for: is generate-plus-check usable at this size.

Looks wrong if: we time a lab dump of `ir.json` rather than the customer folder, or the machine was also running other heavy jobs.
