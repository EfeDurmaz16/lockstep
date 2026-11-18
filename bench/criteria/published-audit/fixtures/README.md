# published-audit fixtures

Hand-written Harbor SDKs and docs pages used as inputs by the published-audit, fleet-report and
drift-matrix criteria. They are copies of the drift-matrix regrade fixtures (2026-11-17): the
Node SDK `harbor-node` 2.3.1 (PUT on update, page instead of cursor, no shipments, a `.d.ts`
Customer without `phone`), the Python SDK `harbor_py` 1.4.0 (singular shipment path, drops the
status filter, renames created_at to created), the reviewed adapters, and the docs plants.
`harbor-opaque` is a bench-made SDK whose routes no static reader can resolve.

Files that TypeScript would compile are stored with a `.txt` suffix and written out under their
real name when a criterion copies the fixture (see `support.ts`).
