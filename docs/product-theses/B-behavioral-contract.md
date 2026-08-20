# B. Behavioral API contract

## Claim

A scenario file is the contract. HTTP, SDKs, CLI, and MCP all execute it.

## Problem

OpenAPI describes shapes. Teams still argue about create → get → list page 2.

## Buyer

The same API team, when they already write fixtures.

## Alternatives

Pact, Arazzo, Postman collections, handwritten integration tests.

## Score

Evidence 3. Harbor has 12 YAML scenarios with capture and ignore. Not a full assert language.

Buyer 3. Contracts are a known category. We are not Pact.

Fit 3. `src/scenario.ts` exists. Asserts are implicit (compare to HTTP).

Moat 2. YAML scenarios are easy to copy.

Pay 2. People do not buy a scenario DSL. They buy the finding.

## Failure

If the scenario is wrong, every surface agrees on the wrong thing.

## Keep

Scenarios stay the execution language. Do not turn them into a second OpenAPI.
