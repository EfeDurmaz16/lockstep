# Modern Treasury: TypeScript SDK vs own published spec

Executed 2026-09-01. Read-only. Companion to `modern-treasury-2026-08-28.md`
(Python run). Parser: `ts-census.py` in this directory (regex-level Stainless
TS resource parser, direct strings + tagged templates, params normalized).
Raw output preserved in session scratchpad `mt-ts/census_result.json`.

## Surfaces

- Spec: same as Python run, `Modern-Treasury/modern-treasury-openapi`,
  `openapi/mt_openapi_spec_v1.yaml`, fetched 2026-09-01 from main.
  **183 operations** (matches Python run count, same-day cross-check).
- SDK: `modern-treasury` (npm) **4.20.1**, repo HEAD 705b77b (2026-08-31).
  **176 operations**, all 176 a subset of the 183 spec ops (zero parser noise).

## Headline

**TS covers 176/183 (96.2%). Python covers 166/183 (90.7%). Of the 17
Python-missing ops, 10 EXIST in TS.** The two SDKs are generated from
different pinned spec snapshots; TS is meaningfully closer to current.

TS has, Python does not: cases (2), journal sources (2), virtual account
settings (2), legal entity associations (2), ping, simulations
legal_entities update_status. All wired in client.ts (client.cases,
client.journalSources, ...), not orphaned files.

Both miss (7): the 4 nested-documents ops, nested ledger-transaction
versions, nested transactions/line_items, and flat
GET /api/documents/{id}/download. Spec tags 6 of these `...Nested` /
"nested path (legacy)", so Stainless appears to skip legacy-tagged ops in
both languages deliberately. The exception is `downloadDocument`
(GET /api/documents/{id}/download): NOT tagged legacy, missing from both
SDKs. Only defensible standalone gap on the TS side.

## Campaign use

- Mail line (drafts-fintech-trio.md): "Your TypeScript SDK has ten of
  these; your MCP server is generated from that SDK." MCP-from-TS-SDK is
  MT's own claim (journal post "Introducing the Modern Treasury MCP
  Server", 2025-04-11; modern-treasury-node README).
- Follow-up 1 ammunition: full cross-SDK disagreement table (this file).
  New evidence rule satisfied.
- Do NOT claim "17 ops unreachable by agents": TS/MCP reaches 10 of them.
  The honest claim is cross-surface disagreement, not blanket absence.

## Method caveats

- Regex parse of `this._client.<verb>(...)` and path template literals;
  misses helper-indirected or dynamically concatenated paths. Spot-checked
  sample of the 63 resource files, no such indirection found, but not a
  line-by-line read of all files.
- getAPIList treated as GET (true for every observed use).
- Spec parsed with shape assumptions (2-space quoted path keys, 4-space
  verbs), verified for all 109 path entries; not a real YAML parser.
- Op-set comparison only (method + normalized path); parameter/schema
  fidelity not checked. No live HTTP calls in this run: this file is a
  static census, the conformance oracle step (live HTTP) is the paid
  diagnostic, per repo rule "HTTP is the conformance oracle".
