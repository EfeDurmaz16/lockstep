# O0 hard-input criterion

Declared before any candidate was scored. Reviewer proposal kept. Thresholds and the rank formula are written here so the table cannot be tuned after a look.

A hard input is a spec that forces the naming and shape passes to invent, not copy. This table stands in for that judgement. It looks wrong when mash is 100 percent only because every operationId is missing, which is no ground truth for a later naming score.

Four signals, all required:

1. **Few reusable schemas.** `components.schemas` (or Swagger `definitions`) count under 15, or schemas per operation is 0.25 or less. Named components are the easy case. Inline-only bodies make every type name ours.
2. **Mashed operation ids.** At least 40 percent of operations have an id that is the path with punctuation stripped, or that contains three or more static path segments in order. A missing operation id counts as mashed for hardness. It does not make the spec eligible for MHARD. MHARD needs an authored `operationId` as ground truth. See `MHARD-DECLARE.md`. Verb-style ids (`listCustomers`, `customers.get`) do not count as mashed.
3. **Fifty or more operations.** Below that the kit already has a green small-band curve. Fifty is the reviewer's floor and the first mid band in M3C.
4. **Sparse parameter descriptions.** At most 40 percent of path, query, and header parameters carry a non-empty description. Zero parameters meets this (there is nothing to copy).

No fifth signal. Version prefixes and group containers were the F3 defect class. Adding them here would pick a spec that flatters a pass we already wrote.

## Rank

Every available OpenAPI file is scored. A row **meets** when all four signals are true.

Hardness, higher is harder:

```
hardness = mashed_rate
         + (1 - min(schemas/ops, 1))
         + (1 - description_rate)
         + min(ops / 500, 1)
```

Among rows that meet, take the highest hardness. Ties break by more operations, then by id alphabetically.

If no row meets all four, the table still publishes, the winner is the highest hardness among rows with 50 or more operations, and that fact is written on the row. Do not relax a threshold after seeing the numbers.

## What is scored

Every OpenAPI file this machine already has, excluding copies:

- `examples/` (harbor, harbor-v2, widget, customer, jikan, whop)
- committed fixtures that are APIs, not one-path unit stubs
- `experiments/corpus/snapshots/` (gitignored, local)
- `experiments/generation/specs/` (gitignored, local)

Excluded: `generated/`, friction and dogfood scratch kits, polish w5 copies, split `$ref` trees that are not a single entry file.

GitHub's official description is an O1 live-oracle candidate. It is scored here like every other file. Winning O0 and being the O1 host are different jobs.
