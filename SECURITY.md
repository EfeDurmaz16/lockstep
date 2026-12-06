# Security policy

## Reporting a vulnerability

Report it privately through GitHub's advisory form: https://github.com/EfeDurmaz16/lockstep/security/advisories/new

Please do not open a public issue. Include the Lockstep version (`lockstep --version`), the command you ran, and the smallest input that shows the problem. Do not include real API tokens; Lockstep never needs one to reproduce a bug in its own code.

You get a first answer within 5 working days. A fix ships as a new release; the advisory names the versions it affects.

## Supported versions

Only the latest release gets security fixes. Lockstep is pre-1.0: a fix does not get backported.

## Scope

In scope: the `lockstep` CLI and library, the kits it generates (SDKs, CLI, MCP server, docs, CI workflows), the composite action (`action.yml`, `action/*.mjs`) and the release tooling under `release/`.

Out of scope: an API that a kit talks to, and the published SDKs Lockstep reads in an audit. Report those to their owners.

## How a release can be checked

- `release/pack.mjs` prints the tarball's sha256 and the generator tree digest, and writes SHA256SUMS.
- `release/sbom.mjs` writes a CycloneDX 1.5 SBOM for a tarball.
- A kit records its generator (version, contract, commit, tree digest) in `artifact-manifest.json`. The action installs exactly that version and refuses a tarball whose tree digest differs from the record.
- `.github/workflows/security.yml` runs zizmor and actionlint over this repository's workflows and every workflow Lockstep renders.

See docs/security.md for what Lockstep reads from the environment and passes to the processes it starts.
