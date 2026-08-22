# Dogfood targets

Criteria written first. Targets named after. Inventory: `INVENTORY.md`.

## Criteria (before any pick)

### Kit

1. Founder-owned (`EfeDurmaz16`), not an employer product we already treat as a customer.
2. A machine-readable HTTP description exists on disk, or can be copied into scratch without editing the source repo.
3. That API does not already ship a published HTTP SDK. Generating a kit has to be a gain.
4. The run uses a reference server from the spec. No live writes.
5. Small enough to finish today. Prefer 30 operations or fewer.

### Maintenance

1. The repo already ships one or more client SDKs.
2. TypeScript and/or Python exist so the four claims can run.
3. Every other shipped language is recorded as NOT COVERED.
4. Prefer a repo the author actually maintains.
5. `pay-kit` wins if it ships SDKs in several languages, because that is the segment where taste and packaging do not apply.

## Apply

### Kit: Grain commerce seed

| Criterion | Grain `fullstack_commerce` | Rejected kit-shaped |
| --- | --- | --- |
| Founder-owned | yes, `~/Documents/grain` | pay playground is Foundation |
| Spec on disk | yes, 5 ops in `crates/grain_codegen/tests/fixtures/fullstack_commerce.openapi.json.golden` | Agentbox, Capsule, Lattice, Atlas, Meridian, shopify/wide-convert, diemission have no OpenAPI |
| No published SDK | yes. Grain emits a Fetch client in-tree. Nothing on npm for this API | Sardis already publishes TS, Python, MCP |
| Reference server | yes. Copy the spec into scratch and `lockstep serve` | Sardis API is hosted only |
| Size | 5 operations | Polar 187 is maintenance-sized and not founder |

This is a fixture API, not a product a stranger pays for. It is still the only founder HTTP description on the machine that does not already ship an SDK. That thinness is a finding.

### Maintenance: pay-kit

| Criterion | pay-kit | Rejected maintenance-shaped |
| --- | --- | --- |
| Ships SDKs | yes, nine languages | Grain does not publish HTTP SDKs |
| TS / Python | yes, both | Ruby/PHP/Lua/Kotlin/Swift are NOT COVERED |
| Author maintains it | yes, day job | Polar is a third-party clone already used as external validation |
| Several languages | yes | Sardis is TS+Python+MCP but has no local API and needs hosted GET only |

Sardis stays a rejected maintenance candidate: hosted spec, no server in the public checkout, live writes forbidden.

Polar stays rejected: not founder-owned, already scored.

## Named

- Kit: Grain commerce seed. Spec copy goes to scratch. Do not modify `~/Documents/grain`.
- Maintenance: `~/oss/pay-kit`. Adapt and check against its playground spec and shipped TS/Python. Do not modify `~/oss/pay-kit`.
