# Install

Node 22 or newer. Python 3 if you will run generated Python or the Harbor demo. pnpm via Corepack.

## This repository

```bash
pnpm install
pnpm build
pnpm lockstep help
```

That is the development install. You do not need `node dist/src/cli.js`.

## Another project

From a built Lockstep checkout:

```bash
pnpm pack
```

Then in the API repository:

```bash
pnpm add -D /path/to/lockstep-0.1.0.tgz
pnpm exec lockstep init
# put OpenAPI at ./openapi.yaml, or edit api.spec
pnpm exec lockstep inspect
pnpm exec lockstep generate
pnpm exec lockstep check
```

`pnpm exec lockstep demo-harbor` runs the Harbor reference demo from the installed package. Harbor is not a customer. It does not need Harbor files in your repo.

The package is private. There is no npm latest tag yet. The tarball is the install we have tested from a clean directory.

Do not put tokens in `lockstep.yaml`. Use `LOCKSTEP_TOKEN`.
