# Pricing revisit after Harbor

Previous answer: a 10-person API team would not pay $22k.

What changed: we can hand them a folder that fails on a published Python client, names the field, and goes green after a patch. That folder exists for Harbor. It does not exist for Attio or Stripe, because we do not have their sandbox.

## $5k audit

Yes, if they give OpenAPI plus at least one published client path, and ideally a sandbox.

The artifact is `lockstep audit --config`.

## $22k wedge

Renamed in the pitch: production client conformance infrastructure. Not TypeScript + MCP + harness.

Still no, until a real customer sandbox is green.

What is missing: their key, their published package loaded as a surface, their CI.

## Decision

A. The $5k audit is the business. Double down on delivery, not on more generators.
