# Agent notes

This folder is a generated Lockstep kit for Grain Generated API Seed.

Use the TypeScript SDK, the Python SDK (sync default, or `Async*` for async), the CLI, or MCP `search` then `execute`. Do not invent operations. The catalog lives in process, not in the model context. Cap is 15 tools.

The customer owns this folder. Nothing here calls a Lockstep server.

## Commands

- Test: `lockstep check`
- Regenerate: `lockstep generate`
- Accept a naming bump: `lockstep upgrade`
- Inspect: `lockstep inspect`
- Drift: `lockstep diff --observe`
- Published clients: `lockstep audit`

On every spec change: update `openapi.yaml`, regenerate, check, then `diff --observe`. Wire adapters before audit.

Token is `LOCKSTEP_TOKEN`. Never write it into this folder, reports, or traces.
