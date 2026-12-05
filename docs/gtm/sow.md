# Sample statement of work

**Project.** Lockstep agent-readiness kit for [Company] `[API name]`.

**Scope.** One OpenAPI document. One command writes the folder they own: TypeScript SDK, Python SDK, Go module, a CLI and an MCP server over one kit table, docs, examples, skills, `openapi.yaml`, `lockstep.yaml`, leftover `ci/lockstep.yml`, and a README that says how to regenerate. `lockstep check` runs four sampled checks over a fresh temporary regeneration against a reference server built from that spec; it does not read the delivered folder. The customer owns the code. Nothing in the folder requires calling us.

**Out of scope.** Hosting their API. Rewriting the service. A public docs portal. A hosted control plane. Accounts. Dashboards. Extra execution languages. Cloning their existing SDK style. A claim that the kit beats a hand-written vendor SDK.

**Time.** Starter: about two weeks after the spec is in hand. Growth: say two months in the SOW. First Growth does not fit one calendar month.

**Price.** Starter $22,000. Growth $42,000.

**Acceptance.**

1. `lockstep generate <their spec> --out kit` writes the folder from a cold spec. No prior `lockstep.yaml` is required.
2. A stranger can follow the README and run `lockstep generate` again from that folder.
3. `lockstep check` passes its four sampled checks against the reference server, or names which check failed. It verifies a fresh temporary regeneration, not the delivered folder, and it is not a published-client audit.
4. On every spec change the leftover `ci/lockstep.yml` runs generate, check, and `diff --observe`. `lockstep audit` compares published clients to live HTTP after they wire adapters.

**Maintenance.** Regenerate plus conformance plus drift on every spec change.

**Not promised.** A green suite on every public spec. M3C is 24/24 on the 24 corpus specs with 30 or fewer operations, 23/23 on the 23 specs with 31 to 100 operations, and 51/51 on every corpus spec over 100 operations. A blind-panel win against the frozen vendor list (earlier MB 2/13; MBF 0/7 after the shared-resource picker). A taste win over Stainless, Speakeasy, or Fern (mapped B-model is 47/48 vs 47/48). Executed Go.

**Also available.** A $5,000 audit of published clients vs sandbox HTTP. Credit 100% if they buy a kit within 60 days. That SOW is not this one.
