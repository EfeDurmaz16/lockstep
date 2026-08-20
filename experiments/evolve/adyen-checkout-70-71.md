# Adyen Checkout 70 → 71

Predicted `lockstep diff` on published OpenAPI files. Not a customer. Not observed against Adyen HTTP.

Specs fetched 2026-08-20 from [Adyen/adyen-openapi](https://github.com/Adyen/adyen-openapi):

- `json/CheckoutService-v70.json` 28 operations
- `json/CheckoutService-v71.json` 28 operations

Same path count. The pair still differs.

| Kind | Count |
| --- | --- |
| breaking | 32 |
| warning | 0 |
| safe | 3 |

Almost all breaking rows are `field-removed` on `DonationPaymentRequest`. Spot-check of the raw schemas: v70 has 75 properties, v71 has 43. That is a real slimming, not a `$ref` merge miss.

Safe adds: `CheckoutForwardResponse.pspReference`, stored-method `mandate`, amount-update `lineItems`.

Observed impact is not run. Checkout needs an Adyen key. Polar 2026-04 vs 2026-10 is still not a change pair.

Command:

```
lockstep diff experiments/corpus/snapshots/adyen-checkout-v70.json experiments/corpus/snapshots/adyen-checkout-v71.json
```
