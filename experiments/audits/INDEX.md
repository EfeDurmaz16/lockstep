# Audits

Ten reports from the 2026-08-20 campaign. No fake customers.

| API | Compile (run 2) | Live HTTP | Offer |
| --- | --- | --- | --- |
| [JSONPlaceholder](jsonplaceholder.md) | PASS | PASS, conformant | public demo |
| [Attio](attio.md) | PASS | not run | audit first |
| [Buttondown](buttondown.md) | PASS | not run | audit / thin wedge |
| [Kit](kit.md) | PASS | not run | client + suite, not MCP |
| [Column](column.md) | PASS | not run | suite vs sandbox |
| [Customer.io Track](customer-io.md) | PASS | not run | weak (they have SDKs) |
| [PayPal Orders](paypal.md) | PASS after sanitize | not run | fixture |
| [Adyen Checkout](adyen.md) | PASS after sanitize | not run | fixture |
| [incident.io](incident-io.md) | PASS | not run | qualify |
| [Stripe](stripe.md) | PASS after IR omit | not run | stress test, not a sale |

Template: [TEMPLATE.md](TEMPLATE.md)
