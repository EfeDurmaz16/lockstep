# MHARD

Declared in `MHARD-DECLARE.md` before this re-run. Human name is the authored `operationId`. A missing id is no ground truth.

## Httpbin (O0 winner): NOT MEASURED

Httpbin has 73 operations and zero `operationId`s. Mash is 100 percent because a missing id counts as mashed for hardness. That is the opposite of MHARD ground truth.

The first O3 cell compared `resource.method` to the parser fallback (`anything_list_2`). That is a null measurement, not 0/73. The cell is **NOT MEASURED**.

The spec stays off git.

## Eligible spec

Hardness is unchanged. MHARD requires authored ids on at least half the operations.

Attio is second on hardness and has zero authored ids. It is not eligible.

Highest hardness among eligible scored files: **pagerduty** (465 ops, 465 ids, mash 4.1%, hardness 2.341). GitHub is eligible and lower hardness. The snapshot is local only.

## Score (pagerduty)

| Metric | Value | Method |
| --- | --- | --- |
| MHARD | **0/465** | `namesAgree(resource.method, authored operationId)` |
| MHARD-role | 349/465 | `oursKind === impliedRoleFromMethod(operationId)` |
| MN held-out (unchanged) | 125/2451 | not rewritten |

0/465 is a real score. Every operation has an authored id. The ids are verb-first (`listAbilities`, `getAbility`, `postAlertGroupingSettings`). Ours are `resource.method` (`abilities.list`, `abilities.get`, `alertGroupingSettings.create`). `namesAgree` does not treat those as the same string. MN uses the same helper. Do not retune it for this cell.

Role hits because `listAbilities` implies list and we emit list. Role misses when the id is the HTTP verb (`postAlertGroupingSettings` implies action; we emit create).

Replay: `pnpm build && node experiments/outside/score-mhard.mjs`. Snapshot stays off git. Compact record: `mhard.json`.

## Collision leftovers versus playground artifacts

Numbered suffixes that exist only because two operations wanted the same alias were a generator defect. The public alias now takes the HTTP method or a path segment. It never takes an invented `widgets_update_4` and it never appends `_2`.

Proof is not httpbin. Fixture: `test/fixtures/collision-widgets.yaml` (authored ids `replaceWidget` / `patchWidget` / `getWidget` / `getWidgetAlgorithm`). Nested names are `update`, `patch`, `get`, and `getAlgorithm`. No `/_\d+$/`.

On the pagerduty kit the same generate pass left **0** numbered aliases and **0** invented `*_update_N` ids.

These are not that defect and were not used to tune the namer:

- `anything.anything` on path `/anything`
- `delete_.delete` (keyword escape)
- `list` plus pager on singleton GETs (classifier on a playground spec)

## What this says

Httpbin cannot host MHARD. Pagerduty can, and the house style does not match verb-first operationIds under the MN helper. Collision integers are a fixed leak, measured on a spec that is not httpbin. None of that is a ship vote, and none of it is the old 0/73.
