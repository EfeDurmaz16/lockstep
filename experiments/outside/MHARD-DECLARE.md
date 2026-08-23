# MHARD declaration

Written before generate. Do not edit the method after a score.

Hard spec: the O0 winner, httpbin. Local file `experiments/corpus/snapshots/httpbin.json`. Upstream `https://httpbin.org/spec.json`. The spec stays off git.

## How MHARD is scored

Same functions as MN:

- generated name = `nameOperation` → `resource.method` (`src/semantic-name.ts`)
- agreement = `namesAgree` (`src/semantic.ts`)

Human name on MN is a published-SDK method. Httpbin is not in the semantic vendor list and has no published SDK we map. The only human-authored operation name on this spec is the OpenAPI `operationId`.

So:

- human = `operationId`
- MHARD = agree / total over every operation
- no train/test split (one spec, not a vendor family)
- MN held-out baseline stays 125/2451 and is not rewritten

Role check is reported beside it, same helper as MNR: `oursKind === impliedRoleFromMethod(operationId)`. That is MHARD-role. It is not MN.

## After generate

Read every generated `resource.method` by hand. List each name an owner would not ship, with the reason. That list is not a score and does not change MHARD.
