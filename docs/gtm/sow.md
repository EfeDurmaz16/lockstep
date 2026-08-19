# Sample statement of work

**Project.** Lockstep wedge kit for [Company] `[API name]`.

**Scope.** One OpenAPI document. One resource family. Generated TypeScript SDK, MCP server (≤15 tools), docs, skill pack, and a conformance suite against the sandbox HTTP API.

**Out of scope.** Hosting their API. Rewriting the service. More than two languages. A public docs portal redesign.

**Time.** 5–7 weeks.

**Price.** $22,000. 50% to start, 50% on a green suite in CI.

**Acceptance.**

1. `lockstep generate` reproduces the surfaces from the checked-in spec.
2. The suite runs list/get/create against sandbox HTTP.
3. An injected client lie fails the suite with a field-level cause.
4. A GitHub Action is red when the lie is present and green when repaired.

**Retainer (optional).** $6,000 / month for changelog watch and releases.
