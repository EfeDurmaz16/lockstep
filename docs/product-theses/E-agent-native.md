# E. Agent-native API compiler

## Claim

Agents do better with MCP + skills + JSON CLI than with raw OpenAPI.

## Problem

MCP servers that map 1:1 with endpoints drown the model.

## Buyer

Unclear. Often the same DX team, sometimes an AI platform team.

## Alternatives

Speakeasy Gram, vendor MCP hosts, Mintlify MCP.

## Score

Evidence 1. Bakeoff: 20 Harbor tasks, discoverability only. No LLM was run. MCP is capped at 15 tools and grouped by operation, not by workflow.

Buyer 2. Agent budgets exist. They do not have our proof.

Fit 2. We emit mcp.ts and skills/. We do not measure success.

Moat 1. Without a model bakeoff this is a file generator.

Pay 1. Do not sell agent-readiness.

## Failure

Inventing agent lift. We already stopped until a funded model run.

## Keep

MCP stays a generated surface. No new MCP features unless a customer asks.
