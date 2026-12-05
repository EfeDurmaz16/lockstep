# v1 kits

What a kit written before PR 7 holds for `readSurfaceManifest`'s v1 upgrade: its `surface-manifest.json` (version 1)
and the command table its emitted `cli.ts` carried (`const SPEC: CliSpec = {...}`, saved here as `cli-spec.json`).
Captured at 8418ff6d, the last commit that wrote both files, from `generateSurfaces(parseOpenApi(spec), { sanitizeIds: true,
specText })` on `examples/<kit>/openapi.yaml`, as test/surface-manifest.test.ts built its kit then.
test/surface-manifest.test.ts lays them over a fresh kit to check the upgrade.
