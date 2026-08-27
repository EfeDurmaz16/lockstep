# agent-bench

Measures whether a real agent (headless `claude -p`) completes API tasks better with a lockstep-generated kit than with the bare OpenAPI document and fetch. Fresh reference server per cell, ground truth precomputed with the kit (the four claims already prove it truthful), answers judged mechanically from `answer.json`.

```bash
pnpm build
node experiments/agent-bench/run.mjs <openapi.json> [model]
```

Arms: `kit` (sdk.mjs + README.md + AGENTS.md) and `spec` (openapi.json + fetch). Results land in a temp dir named at the end of the run. The reference server runs out of process because `spawnSync` blocks the event loop for the whole agent turn.

First run (Polar spec, Haiku 4.5): kit 5/8 vs bare spec 6/8. The inversion was the point: it surfaced the pager-surface confusion (`listAll` reads like an array), a reference-server update bug, and a stub-fidelity gap. Re-run after those land.

Honesty notes: ground truth for most tasks is computed with the kit itself, which biases judging toward the kit arm (a kit bug would fail a correct spec-arm answer); the kit losing despite home-field judging strengthens the inversion. Single rep per cell: a one-task difference is binomial noise, treat scores as qualitative until reps are 3 or more. The first published run also pointed the kit agent at an AGENTS.md that documented nothing and withheld README.md, so its numbers partly measured the harness; fixed since.
