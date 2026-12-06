# lockstep audit-surface

Audit a CLI or MCP server a company wrote by hand, against its API.

```
lockstep audit-surface (cli|mcp)=<path | github:org/repo | command | https url>
  [--spec <file>]... | [--docs <url|dir>]
  [--sdk <path | github:org/repo>]...
  [--blackbox] [--base-url-env NAME] [--credential-env NAME] [--token-env NAME]
  [--probe] [--json] [--out <file>] [--baseline <file>]
```

`lockstep audit --surface cli=<...>` runs the same command.

## What it reads

The value after `cli=` or `mcp=` decides how the surface is read.

| Value | Read as |
|---|---|
| An existing folder, or `github:org/repo` | Source. The tools or commands are found by their declarations (MCP SDK `server.tool`, FastMCP decorators, cobra, commander, oclif, click, typer and others) and each is linked to the HTTP requests its handler sends, through Lockstep's one source reader. |
| An `https://` URL | A hosted MCP server. Without `--blackbox` and a token (`--token-env NAME`) nothing about it can be proven: the exit is 2 with `hosted-no-source-no-token`. |
| Anything else | A command line. It is started only with `--blackbox`. |

With `--blackbox` the binary is started (or the URL is called) and its tools are listed with `tools/list`, or its commands are read from `--help`, breadth first, at most 400 commands, 5 seconds each. Help layouts read: cobra, commander, oclif, click, clap and Lockstep's own. Any other layout ends as `blackbox-failed` with the reason. Listed entries are joined to the source's entries by name.

With `--blackbox` and `--base-url-env NAME`, each read-only entry (a `readOnlyHint` of true, or every request it reaches is a GET) is called once. The binary's base URL variable points at a local recording server that answers from the spec's success examples. It never reaches the company's API. `--credential-env NAME` names the variable the binary reads its token from; in this mode it holds a placeholder, never a real token. The requests each call makes are recorded as observed facts, and a tool's structured result is checked against its own `outputSchema`.

Every child process runs through Lockstep's runtime: no shell, an environment built from the allowed names only, a timeout, its own process group.

## The reference

`--spec` (one or more OpenAPI or Swagger files) or `--docs` (a docs URL or folder). With neither, the SDKs given with `--sdk` form the reference by consensus. `--sdk` also lets the reader follow a CLI or MCP server that calls the company's own SDK, and each SDK votes in triangulation.

When a docs or SDK reference leaves out a base path the surface's requests carry (an SDK with `https://api.example.com/v1` as its base URL writes `/users`; a server that builds its own URLs writes `/v1/users`), the shared prefix is taken off before comparing, and a note says so.

## When it is audited

A surface is audited when it has at least one entry and at least 80 percent of its entries reach a request or are local-only (a tool that calls no API), or when the black box called its entries. Otherwise the report says why, with one of these codes, and the exit is 2:

| Code | Meaning |
|---|---|
| `hosted-no-source-no-token` | A hosted server with no source and no credential, or nothing given at all |
| `no-entries-found` | No tool or command declaration was recognized, or the black box listed none |
| `entries-unlinked` | Fewer than 80 percent of entries reach a request or are local-only |
| `source-not-judged` | The source reader did not judge the source, and the entries do not link either |
| `no-reference` | No spec, docs or SDK was given; the inventory and the rules that need no reference are still listed |
| `blackbox-failed` | The binary did not start, or listing failed; the reason is printed |

## Findings

Every finding is a kernel finding with tool `audit-surface`. The sentences are in `src/surface-audit/wording.ts`.

| Code | Kind | When |
|---|---|---|
| `LS-SURF-CALLS-DEPRECATED` | `entry-calls-deprecated` | An entry sends an operation the reference marks deprecated |
| `LS-SURF-CALLS-UNKNOWN` | `entry-calls-unknown` | An entry sends a request the reference has no operation for |
| `LS-SURF-VERB-DIFFERS` | `entry-verb-differs` | An entry sends a path the reference lists with another method |
| `LS-SURF-PATH-DIFFERS` | `entry-path-differs` | An entry's path is near, not equal to, a reference path |
| `LS-SURF-HINT-CONTRADICTS` | `hint-contradicts-method` | `readOnlyHint: true` on a tool that writes, `destructiveHint: false` on one that deletes, `idempotentHint: true` on a POST with no idempotency key input |
| `LS-SURF-DEAD-DEFAULT-HOST` | `dead-default-host` | With `--probe`: a default host the source falls back to gives no DNS answer, refuses the connection, or answers 5xx to `GET /` on two tries 10 seconds apart |
| `LS-SURF-OUTPUT-SCHEMA` | `output-schema-contradicted` | In call mode: a tool's structured result fails its own `outputSchema` |
| `LS-SURF-OPS-WITHOUT-ENTRY` | `operations-without-entry` | A fact, not a finding: how many reference operations no entry reaches. Only when the entry list is complete: a judged source, a list built from a bundled spec, or observed entries |
| `LS-ORG-PINS-OLD-SDK` | `surface-pins-old-sdk` | A fact embedded from `lockstep org`, never recomputed here |

Blame comes from triangulation over the surface, the spec and the sibling SDKs. One surface against one spec is two voices: nobody is blamed (`ambiguous`), and the sentence names both sides. Static evidence keeps a finding at medium or below; only a request seen on a socket can make it high.

Requests a source sends to another host (an extension service, a docs site) are never compared with the API's operations.

## Exit codes

- 0: audited, no finding of severity high or medium.
- 1: audited, at least one such finding.
- 2: not audited (the reason is printed), or a usage error.

`--json` prints `lockstep.surface-audit/v1`. `--baseline <file>` suppresses the findings a `lockstep-baseline.json` lists.
