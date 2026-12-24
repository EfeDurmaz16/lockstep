# F. SDK / client certification

## Claim

The question is not "can we generate a client." It is "does the client you ship agree with the API."

## Problem

Official packages drift. npm latest ≠ docs tag. Python 0.1.0 on Harbor is the existence proof.

## Buyer

The owner of the published package.

## Alternatives

Each team's CI. Language-specific tests. Nobody else's matrix of HTTP vs that package.

## Score

Evidence 4. Harbor published TS PASS, published Python FAIL ×4. Adapters required for official Polar-shaped SDKs. `lockstep adapt` installs npm/PyPI only in a throwaway sandbox. It does not install into the project.

Buyer 4. Package owners care.

Fit 4. `clients:` in lockstep.yaml. Kind `published`. includeGenerated defaults false.

Moat 4. Speakeasy tests the SDK it generated. We test the SDK they already shipped.

Pay 3. Same door, the audit.

## Failure

Official SDKs are not Lockstep-shaped. Without an adapter, certification is a slide.

## Keep

This distinction stays fundamental. Do not default-compare generated twins.
