# D. API compiler

## Claim

OpenAPI becomes TS, Python, Go, CLI, MCP, docs, skills from one IR.

## Problem

Teams want clients. Generators exist and are hated or already bought.

## Buyer

A team with no official SDK, or a team that wants a second language.

## Alternatives

Speakeasy, Fern, OpenAPI Generator, Kiota. Speakeasy is the default Stainless replacement.

## Score

Evidence 3. Corpus TS compile 90.7% after ID sanitize. Compile is not native quality. Clients are thin fetch/urllib wrappers. Harbor found a real generator bug (GET query as body). Fixed.

Buyer 2. They can buy Speakeasy.

Fit 4. `src/generate.ts` exists and is the pipeline.

Moat 1. Generation without verification is a worse Speakeasy.

Pay 1. Do not charge kit prices for compile-only TypeScript.

## Failure

"It compiles" is how this product dies.

## Keep

Generation stays first-class machinery. It is not the wedge. Query params are now typed on TypeScript. That is a quality increment, not a moat.
