# Lockstep audit: PayKit Playground

This folder is the deliverable. Start at `EXECUTIVE.md`.

- `EXECUTIVE.md` is the two-minute story.
- `FINDINGS.md` is every mismatch, worst first.
- `findings/` is one file per finding, with expected, observed, and impact.
- `matrix.md` is scenario × surface.
- `surface-lag.md` is published-client coverage of the current spec.
- `traces/` is the raw HTTP and client observations.
- `reproduce.sh` reruns the suite.
- `ci/lockstep.yml` is the leftover CI workflow.

The API is the source of truth. Clients should agree with it.
