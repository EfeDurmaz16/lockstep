# MHARD declaration

Written before the re-run. Do not edit the method after a score.

## Precondition

MHARD needs a human operation name. That name is the OpenAPI `operationId`.

A missing id is not mashed ground truth. It is no ground truth. Httpbin scored mash 100 percent because every id was absent. Comparing `resource.method` to our own parser fallback is a null measurement, not 0/73.

MHARD runs only when at least half the operations carry an authored `operationId`. Only those operations are scored. If the spec fails that bar, the cell is NOT MEASURED.

Hardness is unchanged. Missing ids still count as mashed for the O0 table. "Has operation ids" is a precondition of MHARD, not a fifth hardness signal and not a retune of the O0 winner.

## Which spec

Among scored files that pass the precondition, take the highest hardness. Same formula, same table, no look-ahead after the number.

Attio was second on hardness and has zero authored ids. It is not eligible.

Applying that rule to the published O0 table, without a MHARD score: httpbin and Attio fail the precondition. The highest hardness among remaining scored files is pagerduty. That is the MHARD spec. GitHub is eligible and lower hardness. Do not switch after the number. The snapshot stays off git.

## How it is scored

Same functions as MN. The method is not edited after the score. The label is.

- generated name = `nameOperation` → `resource.method` (`src/semantic-name.ts`)
- agreement = `namesAgree` (`src/semantic.ts`)
- human = authored `operationId`
- no train/test split
- MN held-out baseline stays 125/2451

`namesAgree` is convention agreement. It stands in for "do we spell the operation the same way the author did, after punctuation fold." It looks wrong when both names are fine and differ only by word order. Do not widen it. MN uses this helper on 2451 held-out pairs.

Role check beside it: `oursKind === impliedRoleFromMethod(operationId)`. That is MHARD-role. It stands in for "did we identify what the operation does." It looks wrong when the authored id is the HTTP verb (`postX` implies action) and we correctly emit create.

Neither cell stands in for "would the owner ship our name." That judgement has no instrument yet.

## After generate

Read collision names by hand on this spec. Integer suffixes that exist only because the namer collided are a generator defect. Playground artifacts (`/anything` → `anything.anything`) are not.
