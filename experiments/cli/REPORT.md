# CLI experiment

Hypothesis: `lockstep run <spec>` is the developer path, and generated CLIs compile.

## Product CLI (measured)

| Command | Result |
| --- | --- |
| `lockstep campaign --sanitize` | 54 specs, written summaries |
| `lockstep drift` | 8/10 |
| `lockstep live` | JSONPlaceholder conformant |
| `lockstep demo-lies` | Python email lie detected |
| `lockstep run examples/widget/openapi.yaml` | 5 operations, 8 files in `lockstep-out` |

## Generated CLIs

Campaign run 2: 49/54 `cli.ts` files compiled. Not executed as agent workflows. No JSON vs JSONL bakeoff. No shell completion test.

## What we learned

The useful CLI today is Lockstep itself (`run`, `campaign`, `drift`, `live`), not the per-API generated CLI.

## Action

Do not promise generated CLIs as the $22k wedge until one is process-tested against HTTP. Keep `lockstep run <url>` as the entry.
