# Change impact

`lockstep diff old.yaml new.yaml` builds one ChangeSet for a spec change. `pr-check`, `bump` and `sync` build the
same one. It holds:

- **Wire changes.** oasdiff 1.38.0 rows (pinned by sha256; see DECISIONS.md, 2026-12-01), each with its rule id,
  level, direction, the operation it lands on and its spec line, grouped into causes with a stable fingerprint. A
  cause shared by many operations is one cause, not many rows.
- **Surface changes.** What each cause does to the CLI and MCP surfaces of the kit, read from the client model:
  a flag that became required, a removed enum value a flag accepted, a renamed tool property. Each one names the
  symbol the user types (`acme widgets list --region`).
- **Decisions.** The level each package needs and the kit's next version. TypeScript, Python and Go levels come from
  the wire change alone until their surface lanes land, and are marked unproven.
- **The verdict.** Fails on a breaking cause nobody approved. It never says "No API change" when a wire change or a
  generated file differs.

It is a spec diff, not HTTP. If the spec lies, the report lies.

## Surfaces named

The CLI command and flag (`acme widgets list --region`), the MCP tool and its properties (the code-mode `mcp.ts` catalog entry or classic tool definition), and, per TypeScript, Python and Go package, the level and version. SDK method names come with the language lanes, which are not built yet.

## The engine

`auto` (the default) uses `LOCKSTEP_OASDIFF` when it reports 1.38.0, else the cached binary (its sha256 checked on
every start against the pinned binary sha256), else downloads the release from GitHub and checks its sha256 before unpacking. When none of that works
the native graph differ runs: the first line says `REDUCED WIRE COVERAGE` and a run that would pass exits 3.
`--engine native` chooses it on purpose and drops the warning; `--engine oasdiff` refuses to run without the binary
(exit 2). `--offline` never downloads. Swagger 2.0 and GraphQL always use the native differ, because oasdiff 1.38.0
does not read Swagger 2.0 schema changes; that is reduced coverage too (the banner, exit 3), unless you pass
`--engine native`.

oasdiff never reads a `$ref` that leaves the document: it would fetch URLs and read local files outside Lockstep's
network policy. A spec split over sibling files is handed to it bundled by Lockstep's own loader; a ref the loader did
not follow (a URL not fetched with `--fetch-refs`, a path outside the spec folder) sends the pair to the native
differ, with the banner. Such a ref is also named on an `UNREAD $REF` line: what it holds is not judged, so the run is
reduced coverage (neutral, exit 3) even under `--engine native`. Pass `--fetch-refs` to read a remote document.

## Predicted and observed

`diff` is predicted and exits 0 on a predicted break (1 with `--fail-on-predicted`). `diff --observe` probes the
stand-in of the new spec; those results are labeled stand-in. Only `diff --observe --base-url <url>` against a live
API is observed, and it exits 1 only when a predicted removal is gone on the wire. It sends GET only.

## Harbor

```text
pnpm lockstep diff examples/harbor/openapi.yaml examples/harbor/openapi-v2.yaml
```

Harbor v2 makes `Customer.email` nullable, removes the `cancelled` order status, requires `country` on a new
shipment and adds `listShipments`. `diff --files` (or `lockstep regenerate`) lists the generated files each package
changes; `bump` says the version.

## Output

`--json` prints the ChangeSet (`format: lockstep.changeset/1`): `engine`, `wire`, `causes`, `surface`, `snapshots`,
`files`, `decisions`, `kit`, `api`, `verdict`, `findings` and `notes`. With `--observe` it also carries `observe` and `observed`.
