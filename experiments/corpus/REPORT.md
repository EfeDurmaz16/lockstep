# Corpus campaign

Hypothesis: a random public OpenAPI file can be parsed and turned into TypeScript, Python, Go, CLI, and MCP files that compile.

## Run 1 (raw identifiers)

54 candidates. Every URL returned a document. Every document parsed. 3 minutes.

| Stage | Count | Rate |
| --- | --- | --- |
| Fetch | 54/54 | 100% |
| Parse | 54/54 | 100% |
| Generate | 53/54 | 98.1% |
| TypeScript compile | 30/54 | 55.6% |
| Python compile | 29/54 | 53.7% |
| Go compile | 48/54 | 88.9% |
| CLI compile | 49/54 | 90.7% |
| MCP compile | 53/54 | 98.1% |

Stripe (621 operations, 4.5 MB spec) is the generate miss: `Invalid string length` while serializing the IR. Mailchimp parsed with 0 operations because every path is a remote `$ref` URL, not an inline operation.

Compile misses are almost all dotted or dashed `operationId` values (`orders.create`, `list-posts`, `weather-forecast-apis_list_1`). Go still compiled because Go identifiers are always PascalCase.

## What we learned

1. Parse is not the product bottleneck. Identifier hygiene is.
2. A 100% parse rate is not a 100% usable-client rate.
3. Huge specs (Stripe) blow up if we inline the whole IR as JSON.
4. Some "OpenAPI" URLs are wrappers or remote-ref indexes (Mailchimp).

## Action

Sanitize identifiers. Omit huge `ir.json`. Rerun as run 2. Do not call run 1 a success.

## Run 2 (sanitized identifiers)

Same 54 snapshots. Mailchimp now counted as parse fail (0 operations, remote `$ref` paths).

| Stage | Run 1 | Run 2 |
| --- | --- | --- |
| Parse | 54/54 (100%) | 53/54 (98.1%) |
| Generate | 53/54 (98.1%) | 53/54 (98.1%) |
| TypeScript compile | 30/54 (55.6%) | 49/54 (90.7%) |
| Python compile | 29/54 (53.7%) | 51/54 (94.4%) |
| Go compile | 48/54 | 48/54 |

Stripe generate now passes. Remaining TypeScript misses: GitHub, Box, ElevenLabs, beehiiv. Remaining Python misses: Asana, Okta.

## What changed

Identifier sanitization is now the default. A compile rate that doubles after one fix is the first improvement loop.

Compile is still not execute. See `experiments/live/REPORT.md`.
## Run 3 (frozen nightly corpus, full L1 + L2)

Executed 2026-09-02 on main, Node 26.7.0, Python 3.9.18. 166 specs in the frozen
dataset `nightly-public-openapi-v1`. Local run, so the evidence is
self-attested and cannot promote: promotion needs a CI runner.

The GitHub spec had drifted from the frozen lock (`content changed`), and fetch
is all-or-nothing, so the nightly could not materialize at all until the lock
was refreshed. Only the GitHub entry changed.

| Stage | Result |
| --- | --- |
| Materialize | 166/166 verified, 165 objects written |
| L1 strict compile | 166/166 compiled, 0 TypeScript errors, 9872 modeled operations |
| L1 quality | fail: 288 operations omitted across 19 specs |
| L2 four claims | 105/166 pass, 61 fail |
| Aggregate | 8 shards, 580 KB evidence, integrity checked |

L1 omission reasons:

| Reason | Operations |
| --- | --- |
| request body content-type text/xml is not supported | 188 |
| method not supported | 32 |
| request body content-type */* is not supported | 25 |
| success response range 2XX is not supported; exact success status required | 20 |
| request body content-type application/octet-stream is not supported | 5 |
| request body content-type application/jwt is not supported | 5 |

L2 failures by root cause:

| Root cause | Specs |
| --- | --- |
| Python model field shadows its own type | 23 |
| refused: the spec has omitted operations | 19 |
| no runnable scenario or example could be synthesized | 10 |
| SDK vs HTTP findings | 5 |
| README Python example raises | 3 |
| README TypeScript example does not typecheck | 1 |

### Finding 1: a Python model field that shares its type name breaks the client

23 specs, 155 occurrences. The generated Python model emits

```python
pagination: Optional[pagination] = _Field(default=None)
```

The class body binds `pagination` to a `FieldInfo`, so when pydantic resolves the
postponed annotation it finds that value instead of the TypedDict:

```
TypeError: typing.Optional requires a single type.
Got FieldInfo(annotation=NoneType, required=False, default=None).
```

Reproduce with any affected kit:

```
lockstep generate <api-video spec> --out kit
python -c "import sys; sys.path.insert(0, 'kit'); import sdk"
```

Annotations that fail, most frequent first:

| Annotation | Occurrences |
| --- | --- |
| `Optional[pagination]` | 10 |
| `Optional[issue]` | 10 |
| `Optional[Union[Tags, object]]` | 10 |
| `Optional[Union[Id, object]]` | 10 |
| `Optional[Union[ScheduleConfiguration, object]]` | 10 |
| `Optional[Union[ResourceTypeOptInPreference, object]]` | 10 |
| `Optional[Union[TypedLinkSpecifier, object]]` | 10 |
| `Optional[Union[RepositoryAssociation, object]]` | 10 |

The TypeScript surface of the same specs compiles and runs, so this is a Python
emitter bug, not a spec problem. It is the single highest-leverage failure in
the corpus: it is one rule, and it is 23 of 166 public specs.

### Finding 2: six specs are at the per-spec time budget

apple-app-store-connect, asana, guru-agco-ats-com, guru-airbyte-local-config,
guru-alertersystem-com, guru-amazonaws-com-auditmanager reported `incomplete`
when eight shards ran concurrently on one machine, then all six passed when run
alone (36s to 291s). alertersystem at 291s is inside the 300 second budget by
nine seconds, so CI will flake on it under load.

### Finding 3: the refuse-to-run gate is the second largest bucket

19 specs never reach a verdict because the compiler omitted an operation, mostly
`text/xml` request bodies in the AWS specs. The gate is correct. The question is
whether the nightly should carry a dataset-level waiver so those specs still
report the claims they can prove.

