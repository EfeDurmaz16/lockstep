# Fleet fixtures

A made-up API ("Formo") with one small hand-written client per language and a
docs folder. Each client is written in the call style of real hand-written
SDKs (wrapper transports, string concatenation, interpolation, format strings,
verb constants) so the route readers are tested on the shapes they meet in the
wild. No third-party SDK source is vendored here.

Drift is injected on purpose. test/fleet.test.ts asserts the exact rows:

| What | Where |
| --- | --- |
| Verb drift on /user/history | python and others send GET, node sends POST (form body) |
| Prefix drift on logout | node calls /v1/user/logout, the rest /user/logout |
| Documented, in no SDK | the /label routes in docs/api.md |
| Missing in one SDK | php has no DELETE /form/{id} |
| SDK only | go calls GET /user/report/{id} |
| Parameter drift | node sends direction on GET /user/forms, python does not |
