# Delivery playbook

Customer 10 must be cheaper than customer 1. That only happens if every job leaves residue in the harness.

## 01 Audit ($5k, 1 week)

Read their public API, official SDKs, changelog, and GitHub issues. Write a drift report. Name the first resource. If they have no OpenAPI, we write one for that resource only.

## 02 Normalize

OpenAPI → IR. Record pagination, auth, errors, nullable fields. Do not generate yet if the spec lies.

## 03 Surfaces

Generate TypeScript SDK + MCP + docs + skill pack from the IR. Add CLI and Python when they buy the full kit.

## 04 Conformance

Stand up a replay of their sandbox or a recorded fixture. Same scenarios through HTTP, TS, Python, CLI. The HTTP response is the oracle.

## 05 CI

GitHub Action on their client repos. Red build on mismatch. Optional repair PR.

## 06 Handoff

They own the generated repos. We own the harness config.

## 07 Retainer

Changelog watch. Regen. Suite. Release. Monthly written report of mismatches caught.

## What becomes product

Any step we repeat twice by hand gets a command:

- `lockstep ingest`
- `lockstep generate`
- `lockstep check`
- `lockstep demo-lies`
