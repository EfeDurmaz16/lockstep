# MHARD

Declared in `MHARD-DECLARE.md` before the re-run. Human name is the authored `operationId`. A missing id is no ground truth.

## Httpbin (O0 winner): NOT MEASURED

Httpbin has 73 operations and zero `operationId`s. Mash is 100 percent because a missing id counts as mashed for hardness. That is the opposite of MHARD ground truth.

The first O3 cell compared `resource.method` to the parser fallback (`anything_list_2`). That is a null measurement, not 0/73. The cell is **NOT MEASURED**.

The spec stays off git.

## Eligible spec

Hardness is unchanged. MHARD requires authored ids on at least half the operations.

Attio is second on hardness and has zero authored ids. It is not eligible.

Highest hardness among eligible scored files: **pagerduty** (465 ops, 465 ids, mash 4.1%, hardness 2.341). GitHub is eligible and lower hardness. The snapshot is local only. The pick was not changed after the number.

## Convention agreement (pagerduty)

`namesAgree` lowercases and strips `[_-./]`. It does not touch word order.

```
normalizeName("abilities.list")  === "abilitieslist"
normalizeName("listAbilities")   === "listabilities"
normalizeName("abilities_list")  === "abilitieslist"
namesAgree("abilities.list", "listAbilities")  === false
namesAgree("abilities.list", "abilities_list") === true
```

Pagerduty authors verb-first. We emit resource-first. No operation on that spec can agree, no matter how good either name is. The arithmetic is 0/465. The question it answers is convention, not quality. The helper is the MN helper. It was not retuned.

| Metric | Value | What it is |
| --- | --- | --- |
| MHARD-role | **349/465** | we identify what the operation does three times in four |
| convention (`namesAgree`) | 0/465 | resource-first vs verb-first, by construction |
| MN held-out (unchanged) | 125/2451 | not rewritten |

Role hits because `listAbilities` implies list and we emit list. Role misses when the id is the HTTP verb (`postAlertGroupingSettings` implies action; we emit create).

Replay: `pnpm build && node experiments/outside/score-mhard.mjs`. Snapshot stays off git. Compact record: `mhard.json`.

## Name quality: unanswered

Neither string equality nor role match tells us whether pagerduty's owner would ship `abilities.list`. That needs a reader, not two strings. A new instrument was not defined here. Defining one after seeing the names would be another proxy declared after the look. The hard-input quality question stays unanswered.

## Collision leftovers versus playground artifacts

Numbered suffixes that exist only because two operations wanted the same alias were a generator defect. The public alias now takes the HTTP method or a path segment. It never takes an invented `widgets_update_4` and it never appends `_2`.

Proof is not httpbin. Fixture: `test/fixtures/collision-widgets.yaml` (authored ids `replaceWidget` / `patchWidget` / `getWidget` / `getWidgetAlgorithm`). Nested names are `update`, `patch`, `get`, and `getAlgorithm`. No `/_\d+$/`.

On the pagerduty kit the same generate pass left **0** numbered aliases and **0** invented `*_update_N` ids.

These are not that defect and were not used to tune the namer:

- `anything.anything` on path `/anything`
- `delete_.delete` (keyword escape)
- `list` plus pager on singleton GETs (classifier on a playground spec)

## What this says

Httpbin cannot host a naming score. Pagerduty can host convention and role. Role is 349/465. Convention is zero by construction. Whether the names are shippable on a hard spec is unanswered. Collision integers are a fixed leak, measured on a spec that is not httpbin. None of that is the old 0/73.
