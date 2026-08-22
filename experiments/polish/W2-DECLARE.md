# W2 declaration

Written before any MDLT score. Do not add a spec after seeing a number.

## What is measured

Each flag is measured alone, then all three together.

- MD: the frozen DX scoring set (`harbor`, `widget`, `polar-slice`, `pokeapi-slice`, `sse`).
- MQ: `harbor`, `widget`, `polar-slice`, `pokeapi-slice`, `stripe`, `polar`, `incident-io`.
- DET: generate Harbor twice with the same flags and compare bytes.

MQ adds `stripe`, `polar`, and `incident-io` because W1 already showed they have operation descriptions. The two slices are the docs-run pair. Nothing is added after a W2 number.

## Flags

| Flag | Meaning | Default while measuring |
| --- | --- | --- |
| `fullDocs` | spec description, param descriptions, `@returns` | off |
| `conventionalOrder` | create, get, update, delete, list, action | off |
| `blankLineRhythm` | one blank line between methods | off |

Keep a flag only if MQ or MD moves. Revert the rest. DET must still pass.
