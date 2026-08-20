# Audits

Harbor is the live deliverable. The ten company folders are public-information static audits. No fake customers. No invented field bugs.

| API | Mode | Meaningful finding | Offer |
| --- | --- | --- | --- |
| [Harbor](harbor.md) | live | Yes. Published Python lies on email, status, cursor, shipment path. After fix: 0 findings. | Reference demo |
| [JSONPlaceholder](jsonplaceholder.md) | live | No. HTTP, TS, Python agreed on GET /posts/1. | Public demo only |
| [Attio](attio.md) | static | No live mismatch. OpenAPI + MCP, no official REST SDK. | Audit if they give a sandbox |
| [Buttondown](buttondown.md) | static | No live mismatch. Spec, no official SDK. | Audit / thin kit |
| [Kit](kit.md) | static | No live mismatch. | Audit |
| [Column](column.md) | static | No live mismatch. They tell you to generate clients. | Suite vs sandbox |
| [Customer.io](customer-io.md) | static | Docs say OpenAPI 3.0. Files are 3.1.0. Not a body lie. | Weak |
| [PayPal](paypal.md) | static | No sandbox run. | Fixture |
| [Adyen](adyen.md) | static | No sandbox run. | Fixture |
| [incident.io](incident-io.md) | static | Public spec, no official REST SDK, no sandbox. | Qualify |
| [Stripe](stripe.md) | static | Compile stress test. No live key. Do not claim we caught stripe-go. | Not a sale |
| [Polar](../prospects/polar.md) | static | api.polar.sh/openapi.json is 404. REST needs a token. | Tickets, not harness |

8 of 10 company audits produced nothing a buyer would pay $5k to hear without a sandbox. That is evidence. Harbor is why the audit is still a product.
