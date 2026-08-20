# wd-043 Discount interface dropped coupon

Incident: https://github.com/stripe/stripe-node/issues/2705

The TypeScript Discount interface omitted `coupon` after a types regen. Live objects still had the field. JSON-body compare of thin clients stayed quiet because extra keys are kept.

Types-only compare flags `extra_field` when the GET body has a key the published type does not declare.

Repro: `test/types-only.test.ts`. Fixture: `test/fixtures/types-only/lies.d.ts`.

This is the class of lie, not a live Stripe token run.
