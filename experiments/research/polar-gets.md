# Polar GET catalog (2026-10)

Source: public `https://polar.sh/docs/openapi/2026-10.openapi.json`. 93 GET operations. 49 have no path params.

## Core lists used for Level 2

organizations, products, customers, orders, subscriptions, checkouts, benefits, discounts, refunds, files, checkout-links, custom-fields, license-keys, meters, webhooks/endpoints, payments, disputes, event-types.

## Skipped on purpose

- `customer_portal:*` needs a customer session token
- `oauth2:*`
- `*:export` and `metrics:get` (dates / file responses)
- all POST/PATCH/DELETE

Retrieves run only after a list returns an `id`. This sandbox had an organization id and empty product/customer/order lists.
