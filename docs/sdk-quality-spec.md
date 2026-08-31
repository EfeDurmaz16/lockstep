# Deterministic SDK quality review

This protocol is an offline promotion gate for generated SDK artifacts. It prepares a blind, replayable review. It does not run a model during `generate`, `check`, or `publish`, and a model never edits a sold artifact.

The blind review implementation is library-only in `src/sdk-quality-review.ts`. It intentionally has no model invocation in the CLI, generation, check, or publication paths.

## Deterministic production gate

`pnpm quality:check` runs the hidden `lockstep quality-pass` command. It regenerates every registered kit twice into distinct empty directories, compares the complete trees byte for byte, inspects the sold TypeScript and Python declarations, and verifies the reviewed golden identity. It executes the complete artifact proof again, materializes the npm tarball, wheel, and sdist, replays each archive SHA-256 from disk, and requires the resulting proof digest to equal the reviewed promotion proof.

Npm still decides and reports the package file set. Lockstep then runs the generated dependency-free `ci/canonicalize-npm.mjs` tool over that tarball before install, digest, or publish. The tool sorts paths by bytes, rejects links and unsafe members, fixes tar ownership, modes, and timestamps, and writes a platform-independent gzip stream. This keeps the sold npm archive byte-reproducible across the pinned macOS and Linux build environments instead of trusting npm's platform-specific tar headers.

This command is credential-free and model-free. It never promotes a changed golden, accepts a finding, or edits generated output. Golden capture remains a separate reviewed production action that executes the complete artifact proof for every kit.

## Authority and state

```mermaid
flowchart LR
  P[Pinned provenance] --> M[Common operation map]
  M --> B[Immutable blind bundle]
  B --> C[Independent critic proposal]
  B --> A[Independent adversary proposal]
  C --> R[Evidence replay]
  A --> R
  R --> H[Separate human decision]
  H --> G[Promotion input]
```

Only `H` has acceptance authority. The critic and adversary return proposals. The promotion input is valid only when the original generated trees still match their pre-review hashes and an independently stored `truth.json` SHA-256 still matches.

## Pair provenance

The two provenance relations are different types and cannot be relabeled after a result.

| Relation | Required proof | What it permits |
| --- | --- | --- |
| `same-spec` | One pinned spec SHA-256 plus that exact hash for both sides | A claim about two artifacts built from the same spec snapshot |
| `same-api` | One pinned API identity artifact plus versioned artifact hashes for both sides | A narrower claim about two clients for the same API |

`same-api` is not upgraded to `same-spec` because both projects mention the same OpenAPI URL. Private overlays, generator configuration, endpoint selection, or unpublished inputs can still differ.

`experiments/sdk-quality/supermemory-python-3.59.0/provenance.json` is the only tracked pair in this change. It records:

- official `supermemory==3.59.0` wheel SHA-256;
- the pinned API document SHA-256 referenced by the official pipeline metadata;
- the generated Python artifact SHA-256 from the local delivery kit;
- the 25 normalized operations mapped on both sides;
- byte-identical pinned spec hashes for both sides, while keeping private generator configuration outside the claim.

That tracked record predates the tree-v1 preparation authority and preserves acquisition digests. It must be refreshed from the exact materialized roots before it can enter a new review preparation run. Parsing the historical record is not promotion approval.

The 15 spec-only operations are outside the quality review set. Their absence may be intentional. This evidence does not support a claim that the generated client is better than Stainless or any commercial generator.

## Bundle construction

The caller supplies two read-only artifact roots, the exact pinned spec or API evidence bytes, and an explicit mapping for each operation. Artifact provenance SHA-256 values use the `sdk-quality-tree-v1:utf8-path-byte-order:path-nul-file-sha256-nul` authority: relative paths sorted by unsigned UTF-8 bytes and each regular file's byte SHA-256, with NUL separators and a domain prefix. This binds provenance to the exact tree inspected by the review. The shared evidence SHA-256 covers the raw supplied spec or API evidence bytes. Each mapping has an HTTP method, path, stable operation ID, and a source path plus inclusive line range for both artifacts.

Only the intersection declared in provenance may enter the bundle. An operation without a mapping on either side fails preparation.

```text
review-root/
├── bundle/
│   ├── PROMPT.md
│   ├── manifest.json
│   ├── operations.json
│   └── sources/
│       ├── a/op-001.txt
│       └── b/op-001.txt
└── truth.json
```

`truth.json` is never below `bundle/`. It holds artifact identity, the side assignment, provenance, original paths, and original line ranges. The bundle holds neutral operation IDs and blinded excerpts only.

Preparation is deterministic:

1. Parse strict provenance and reject mixed `same-spec` and `same-api` fields.
2. Hash every regular file in each generated tree, reject symlinks and special files, and require both artifact provenance hashes to equal those tree authorities.
3. Sort the mapped common operations by stable operation ID.
4. Assign left and right to A and B with `sha1(pairId)[0] % 2`, the existing rival review rule.
5. Reject secret-like source material before any transformation.
6. Remove declared product and generator tokens from paths, symbols, and excerpts, then scan the transformed text again.
7. Write the blind bundle to a separate empty directory.
8. Hash both generated trees again and fail if either hash changed.
9. Hash the complete bundle, then write `truth.json` outside it and return its SHA-256 for independent coordinator storage.

The two artifact roots must resolve to different real directories. Symlink aliases below their shared caller-owned parent are rejected. The output directory is resolved through its nearest existing ancestor before any directory or file is created. Preparation writes the complete review into an independent private staging directory, then publishes it with one directory rename. No pathname below the caller-supplied output is written before that rename. The output cannot contain either sold artifact tree, and neither sold artifact tree can contain it.

## Frozen review axes

Every finding selects exactly one axis. A reviewer cannot invent a new scoring axis after seeing a pair.

| Axis | Required question | Minimum useful evidence |
| --- | --- | --- |
| `operation-input-ergonomics` | Does each operation expose an operation-specific input shape instead of one generic bag? | Both mapped operation signatures |
| `typed-streaming-events` | Are stream events named, discriminated, and payload-typed instead of `unknown` chunks? | Stream return type and event variants |
| `auth-provider-lifecycle` | Does provider auth carry attempt identity, cancellation, and a bounded timeout? | Provider interface and call site |
| `granular-timeouts` | Can callers control connect, read, write, pool, and total limits where supported? | Public options and transport mapping |
| `parameter-error-docstrings` | Are public parameters, return contracts, and raised errors documented completely? | Signature plus adjacent docstring |
| `runtime-ci-matrix` | Does CI cover the supported runtime floor and ceiling with third-party actions pinned to commits? | Runtime matrix and action references |
| `ir-diff-semver` | Does the version bump cover the proven IR change? | Before and after IR hashes, diff class, and declared version |

An axis that is not present in the prepared common excerpts yields no finding. The reviewer cannot search the repository to fill the gap.

## Strict proposal schema

Each run has fixed `reviewId`, `bundleSha256`, and generated-tree hashes. It also has a unique `runId`, unique `reviewerId`, one role, `proposalOnly: true`, and zero or more findings.

Each finding requires:

- stable finding and common operation IDs;
- target side, frozen axis, category, and severity;
- a narrow claim, consequence, recommendation, and confidence;
- at least one citation to the target side;
- exact relative bundle path, inclusive lines, verbatim snippet, and lowercase SHA-256.

Unknown fields fail parsing. This rejects embedded `accepted`, `decision`, `patch`, and similar authority claims. Patch markers in a recommendation also fail. Absolute paths, Windows paths, traversal, control characters, and secret-like values fail.

The evidence SHA-256 covers the exact cited snippet. Replay reads the cited bundle file, extracts the inclusive line range, checks byte-for-byte text equality, then checks the hash. Evidence for another common operation is rejected.

## Independent runs and human decision

The critic and adversary must have different `runId` and `reviewerId` values. Each value must exactly match the run and reviewer identity assigned by the coordinator before validation. Finding IDs are unique across both runs.

The human decision is a third artifact with `authority: "human"`. It names both independent run IDs and resolves every proposed finding exactly once as `accepted`, `rejected`, or `deferred`. Its `decidedBy` value must match the human authority ID supplied by the coordinator and cannot be either reviewer identity. Validation also requires the SHA-256 of the exact decision artifact that the coordinator approved independently.

The decision artifact contains no source mutation. Accepted findings still require a separate implementation change and the normal generation, conformance, artifact, and publication gates.

## Promotion and network boundary

The protocol consumes pinned local artifacts. No network fetch is part of bundle preparation, proposal validation, evidence replay, or human decision validation. A promotion pass that needs a remote package or spec must pin and materialize it before this protocol starts.

Promotion must fail closed when:

- provenance does not parse;
- a mapped operation is absent from the provenance intersection;
- a secret, brand token, unsafe path, symlink, or patch appears;
- the bundle hash or either generated-tree hash changes;
- critic and adversary identities are not independent;
- evidence does not replay;
- a model tries to decide a finding;
- the human decision omits or invents a finding.
