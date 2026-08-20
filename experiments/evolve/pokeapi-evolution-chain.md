# PokeAPI evolution-chain field rename

Predicted `lockstep diff` on two PokeAPI OpenAPI commits. Not a customer.

Specs fetched 2026-08-20:

- `b9b12377de/openapi.yml` 97 operations
- `4070d63668/openapi.yml` 97 operations

Same op count. `info.version` stays 2.7.0. The pair still differs.

| Kind | Count |
| --- | ---: |
| breaking | 4 |
| warning | 2 |
| safe | 0 |

`api_v2_evolution_chain_retrieve` drops `region_id` and `base_form_id` and requires `region` and `base_form`.

## Live observe (2026-08-20)

```
lockstep diff experiments/corpus/snapshots/pokeapi-evolution-before.yml \
  experiments/corpus/snapshots/pokeapi-evolution-after.yml \
  --observe --base-url https://pokeapi.co \
  --scenarios experiments/evolve/pokeapi-evolution-chain.yaml
```

Scenario fills `{id}=67`. No token.

| Score | Count |
| --- | ---: |
| predicted breaking | 4 |
| observed gone | 2 |
| spec-ahead | 0 |

Live `GET /api/v2/evolution-chain/67/` has `region` and `base_form` (19 each) and no `region_id` / `base_form_id`. Required-adds were not scored as gone. Field removals are a true positive.

`lockstep regenerate` on this pair first reported no surface change. Generated TypeScript collapsed objects deeper than 3 levels, or with more than 16 properties, to `unknown` / `Record<string, unknown>`. Depth is now 8 and the property cap is 48 so the rename is visible in `sdk.ts`.

## Command

```
lockstep diff experiments/corpus/snapshots/pokeapi-evolution-before.yml experiments/corpus/snapshots/pokeapi-evolution-after.yml
```
