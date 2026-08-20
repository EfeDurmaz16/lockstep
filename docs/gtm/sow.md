# Sample statement of work

**Project.** Lockstep conformance audit for [Company] `[API name]`.

**Scope.** One OpenAPI document. One published client family compared to sandbox HTTP. Deliverable is the folder `lockstep audit` writes today: `EXECUTIVE.md`, `FINDINGS.md`, `findings/`, `matrix.md`, `traces/`, `reproduce.sh`, `ci/lockstep.yml`, and `report.html`.

**Out of scope.** Hosting their API. Rewriting the service. A public docs portal. Generated replacement clients unless they set `includeGenerated`. MCP as a sold surface. Extra execution languages. A $22k kit.

**Time.** 1 week.

**Price.** $5,000.

**Acceptance.**

1. `lockstep audit` writes the folder above from their spec, adapters, and sandbox HTTP.
2. An injected client lie fails the suite with a field-level cause.
3. The leftover `ci/lockstep.yml` is red when the lie is present and green when repaired.
4. `lockstep audit --demo` regenerates the Harbor before/after folders and `harbor-demo.html` from a live reference run. The HTML finding counts are that run's counts. Harbor is not their API.

**Not promised.** A hosted control plane. Accounts. Dashboards. A green suite on a foreign customer API. A retainer. Numbers that are not in the audit folder.
