# FRESH2

Blind cold install. Docs in `/tmp/lockstep-fresh2` plus Grain `openapi.json` plus the packed tarball. No `LOCKSTEP_TOKEN`. Network only for the package registry. Words below are the agent's.

Scratch: `/tmp/lockstep-fresh2/app`.

## Count

| Class | FRESH | FRESH2 |
| --- | ---: | ---: |
| blocker | 1 | 0 |
| workaround | 1 | 2 |
| annoyance | 3 | 4 |
| **total** | **5** | **6** |

Import: yes. Verify: yes. `lockstep check` Result: PASS. Four claims green.

The FRESH blocker was N02 (Grain Claim 1 vs `{ok: true}`). That is gone.

## Workarounds

1. `pnpm init` wrote a package.json with `devEngines.packageManager.version` set to `^11.22.0`. `pnpm add` then failed with "Invalid package manager specification in package.json (pnpm@^11.22.0); expected a semver version". I stripped that block by hand so I could install the tarball.

Cost: not ours. pnpm 11 wrote a range this pnpm would not install. No Lockstep change.

2. `lockstep init` wrote a stub `openapi.yaml` for a fake "Customer API" with `/things`. My real spec is `openapi.json` one directory up. The next-step text told me to set LOCKSTEP_TOKEN. I copied the json in and pointed `api.spec` at it instead of using the stub.

Cost: hours to look in the parent directory for an OpenAPI file. Not a blocker. Init already keeps a spec that is already in the project directory. Written, not fixed.

## Annoyances

1. README and getting-started tell me to `pnpm install && pnpm test && pnpm build` as if I am inside the Lockstep source repo. I only have a tarball and an OpenAPI file. I had to open install.md to find the consumer path.

2. README and getting-started link to docs/ci.md, docs/security.md, docs/limitations.md, and docs/change-impact.md. Those files are not in the docs folder I was given.

3. After init the CLI told me to set LOCKSTEP_TOKEN. `inspect` later said auth is none. I left the token unset.

4. The generated README says Auth: none, then says "Token is LOCKSTEP_TOKEN" and the sample constructs the client with `token: process.env.LOCKSTEP_TOKEN`.

Cost: hours to stop mentioning `LOCKSTEP_TOKEN` when inspect says auth is none, and to give a stranger a docs pack that does not assume the compiler tree. Written, not fixed.

## Did it get a working client?

Import: yes. Verify: yes.

Single thing that blocked a verified client on FRESH: Claim 1 on Checkout.start and ProductCatalog.addToCart. That did not block this run.
