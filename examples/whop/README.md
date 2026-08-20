# Whop published-client check

External validation. Not a customer.

Official OpenAPI is not on GitHub. `whopio/docs` ships a Mintlify plant-store stub. The live catalog is Stainless `api.md` (285 configured endpoints). This folder runs the public GET slice.

```bash
pnpm --dir examples/whop install
python3 -m pip install 'whop-sdk==0.0.41'
pnpm lockstep inspect --config examples/whop/lockstep.yaml
pnpm lockstep generate --config examples/whop/lockstep.yaml
pnpm lockstep check --config examples/whop/lockstep.yaml
pnpm lockstep audit --config examples/whop/lockstep.yaml --token unused --out lockstep-audit/whop
```

`--token unused` is not a secret. Official SDKs refuse to construct without an api key. Public `GET /users/j` accepts that dummy Bearer.

`lockstep.yaml` pins `Api-Version-Date: 2026-07-20`. Omit it and HTTP returns `total_usd` / `balances` while the SDKs return `balance`.

Do not POST. Do not add this to the 70-incident headline.
