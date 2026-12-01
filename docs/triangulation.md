# Triangulation: which artifact is out of date

An API is described by several artifacts at once: the OpenAPI spec, the docs site, the SDKs, a CLI, an MCP server, and the live API itself. When two of them disagree, someone has to be fixed. Triangulation decides who, and it refuses to decide when the evidence does not say.

The code is in `src/triangulate`. `docs-check`, `audit-surface` and the org report call it; they do not decide blame on their own.

## The failure it prevents

Before this module, a docs finding was always blamed on the docs. On Resend, the docs page and the Node SDK both show `scheduled_at` on `GET /emails/{email_id}`, the spec does not, and the docs were told they were wrong. Two artifacts against one said the opposite.

The other failure is the confident guess. When only two artifacts disagree and nothing orders them, picking one is a coin toss printed as a fact. Triangulation names both sides and blames neither.

## Claims

A claim is one statement by one artifact about one thing:

| Field | Meaning |
|---|---|
| `artifact` | `spec`, `docs`, `api`, or a surface: `sdk:<label>`, `cli:<label>`, `mcp:<label>` |
| `operation` | the operation key, `GET /emails/{email_id}` |
| `aspect` | what is claimed: `operation` (it exists), `method`, `path`, `query-param`, `body-field`, `response-field`, `required`, `enum-value`, `type`, `auth`, `status`, `deprecated` |
| `name` | the field or parameter, when the aspect has one |
| `value` | `true` or `false`, a verb, a path shape, a type name, a status |
| `evidenceClass` | how the claim was read, from the kernel list (`executed-wire` strongest, `inferred` weakest) |
| `lineage` | which voice the artifact belongs to (below) |

Collectors build claims:

- `claimsFromSpec` reads the spec through `SpecView` and the graph, only for the keys other artifacts raised. A 2,800-operation spec is never expanded in full. Spec claims are `static-resolved`: every reference is followed to its declaration.
- `claimsFromSurface` reads PR 4's claim set for an SDK, CLI or MCP server. A surface says an operation is absent only when PR 4 proved the absence; the claim then has class `absence-proof`.
- `claimsFromDocs` reads example groups bound to an operation. A group bound by prose or adjacency alone speaks at `static-lexical`. The docs say "absent" only with a proof: a complete crawl that documents at least 80 percent of the operations asked about, or a complete response sample on a page generated from a spec.
- `claimsFromWire` reads recorded exchanges with the live API. A success says the operation exists, its status and the fields of its body. A 405 or 501 says the operation does not exist. A 404 says nothing, since the id may simply not exist.

A collector that cannot tell says nothing. Silence is never counted as "false".

## Lineage: when two artifacts are one voice

Five SDKs generated from one spec repeat that spec. Counting them as five voices would let a generator outvote everything else. Artifacts with the same lineage are one voice.

| Artifact | Lineage |
|---|---|
| the spec | `spec` |
| the live API | `api` |
| a surface whose generator manifest names the spec's digest or URL | `spec` |
| a surface whose manifest names another spec X | `gen:X` |
| surfaces with the same generator, no spec pointer, and equal route sets | `gen:<generator>:<route-set hash>` |
| a docs claim from a page generated from a spec | that spec's lineage (`spec` or `gen:X`) |
| a docs claim from any other page | `docs` |
| a CLI or MCP entry that delegates to a sibling SDK | the sibling's lineage |
| anything else | its own artifact id |

If artifacts of one lineage hold different values (a generated SDK that no longer matches the spec it names), the lineage is split by value and each part counts as its own voice.

## The rules

For each key (operation, aspect, name), the voices are compared. The first rule that applies decides.

1. **Deprecated.** A claim that an operation is absent is dropped when the reference marks that operation deprecated.
2. **Self-contradiction.** One artifact says two things, for example two tabs of one docs example with different verbs. That artifact is blamed.
3. **Agree.** One value: not a disagreement.
4. **API corroborated.** The live API and at least one other voice agree. Every voice that differs is blamed.
5. **Documents against API.** At least two independent voices agree and the live API differs. The API is blamed: it does not do what it documents.
6. **Minority of three.** At least three voices, and exactly one differs from at least two that agree. The one is blamed.
7. **Version precedence.** Two voices, both declare an API version (or both a release date), and one is strictly older. The older is blamed.
8. **Two voices.** Two voices and nothing above decides. Nothing is blamed.
9. **Tie.** More than two voices and no single minority. Nothing is blamed.

Rules 4 and 5 apply only to what the wire shows; whether an operation is deprecated is a document's statement only.

Then one more check. A blame needs evidence on both sides: the blamed voice and the strongest opposing voice must each reach `static-resolved` (configurable as `minEvidence`). If either is weaker, the rule becomes **low evidence** and nothing is blamed. Because `absence-proof` is weaker than `static-resolved` in the kernel order, a surface is not blamed for lacking an operation on a static read alone.

## What the verdict says

- `blamed`: the artifacts named out of date. Empty for two voices, tie and low evidence.
- `blame`: the kernel blame, the kind of the blamed artifact. When nothing is blamed, or the blamed artifacts are of two kinds (a spec and the docs), it is `ambiguous`.
- `confidence`: `certain` when an executed request to the live API decides, `high` for a minority of three with static evidence or better on every side, `medium` for version precedence, `low` when nothing is blamed.
- `why`: one sentence. When nothing is blamed it names every side and calls none out of date: "SDK node says the GET /emails/{email_id} response has field scheduled_at, and the spec says the GET /emails/{email_id} response has no field scheduled_at; nothing decides which one is out of date." The sentences live in the `WHY` table in `src/triangulate/blame.ts`.

`disagreementToFinding` turns a disagreement into a kernel finding: code `LS-TRI-<ASPECT>`, kind `<aspect>-disagreement`, subject the first blamed artifact or `api-contract`, one evidence row per voice, and the weakest class among them as the finding's class.

## Worked cases

| Case | Voices | Rule | Blamed |
|---|---|---|---|
| Resend `scheduled_at` on `GET /emails/{email_id}` | docs (hand page), `sdk:resend-node` (hand-written), spec | minority of three | spec |
| DocuSign: 45 operations the Node SDK calls and the public spec lacks | the SDKs (one voice, one generator input), spec; the spec declares the older API version | version precedence | spec |
| the same with no comparable version | same | two voices | none |
| Slack: 183 methods in python-slack-sdk and not in the 2021 spec | SDK, spec | two voices | none |
| the same with the docs or a second hand-written SDK | three voices | minority of three | spec |
| netlify-mcp sends `PUT /api/v1/sites/{site_id}`; the spec has GET, PATCH and DELETE there | MCP server, spec | two voices | none |

These are the fixtures of `test/triangulate-blame.test.ts`.

## Choosing a reference

`chooseReference` picks what surfaces are judged against: the spec when one is given; else the docs when they name at least 20 operations and cover at least 80 percent of what the judged surfaces send; else the operations at least two judged SDKs agree on; else none, and surfaces are listed without judgment. All reference shapes are PR 4's (`src/read/reference.ts`); `referenceFromDocsModel` only writes the docs model in the form PR 4's `referenceFromDocs` reads.
