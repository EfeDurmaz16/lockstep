# G. Continuous API surface consistency

## Claim

APIs change. Clients change. The suite stays in CI.

## Problem

A green audit goes stale on the next release.

## Buyer

The team that already paid for the first audit.

## Alternatives

Their existing CI. oasdiff in GitHub Actions. Speakeasy regenerate-on-PR.

## Score

Evidence 2. We write `ci/lockstep.yml` and `reproduce.sh`. Nobody has run it on a foreign API. Retainer value is unproven.

Buyer 3. Recurring spend needs recurring pain.

Fit 3. Commands exist. No org, no history, no hosted runs.

Moat 2. CI YAML is not a moat.

Pay 2. Do not sell a retainer because recurring revenue sounds good.

## Failure

A green suite on Harbor is not continuous value.

## Keep

Leave the workflow. Prove it on customer 1 before pricing a retainer.
