# Whop published-client check

External validation. Not a customer.

Official OpenAPI is not on GitHub. `whopio/docs` ships a Mintlify plant-store stub. The live catalog is Stainless `api.md` (285 configured endpoints). This folder runs the public GET slice.

```bash
npm --prefix examples/whop ci
uv pip install --python 3.10 --target examples/whop/.pydeps --require-hashes -r examples/whop/requirements.lock
LOCKSTEP_WHOP_PACKAGE_TEST=1 pnpm exec vitest run test/whop-adapter-contract.test.ts
pnpm lockstep inspect --config examples/whop/lockstep.yaml
pnpm lockstep generate --config examples/whop/lockstep.yaml
pnpm lockstep check --config examples/whop/lockstep.yaml
```

The adapters pin both Fern SDKs to `1.0.14` and `Api-Version-Date` to `2026-08-21-1`.
They read auth only from Lockstep's explicit `WHOP_API_KEY` input.
The package smoke test calls only a local fake HTTP server. It does not contact Whop.
The one-operation OpenAPI slice remains historical and must be refreshed from a permitted source before any live audit.

Do not run or publish a live audit without an approved sandbox, GET allowlist, and evidence-retention permission. The historical no-version experiment is not a current SDK defect.

Do not POST. Do not add this to the 70-incident headline.
