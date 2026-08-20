# PokeAPI Level 2

Executed 2026-08-20. No authentication. Harbor is not evidence here.

## HTTP

| Path | Status | Notes |
| --- | ---: | --- |
| `/api/v2/pokemon/1/` | 200 | name=bulbasaur |
| `/api/v2/pokemon/?limit=1` | 200 | count=1351, results=1 |
| `/api/v2/type/1/` | 200 | name=normal |

Spec: PokeAPI 2.10.0, 100 operations, 11 resources, 271 schemas, no auth. Pagination is offset.

## Official wrapper

`pokedex-promise-v2@4.2.3` (listed by the PokeAPI org). Methods inspected at runtime: `getPokemonByName`, `getPokemonsList`, `getTypeByName`.

3/3 official values matched HTTP.

## Generated

`lockstep generate` on the public OpenAPI. Class name is `PokAPIClient` (accent stripped). 3/3 generated values matched HTTP. Wire showed `user-agent: lockstep-generated/0.1`.

0 findings. Do not invent a PokeAPI wrapper bug.
