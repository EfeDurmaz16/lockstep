# stripe-python serialize drops nested APIResource

Source: [stripe-python#1559](https://github.com/stripe/stripe-python/issues/1559), closed wontfix. Not added to the wild-drift 70.

## Hypothesis

`StripeObject.serialize` skips any value that is a `stripe.APIResource`. Assign a PaymentMethod object and the field never leaves the client. Assign the same value as a string and it does.

## Method

Offline on `stripe==15.5.1` (current PyPI, no Stripe key). Also confirmed on 12.0.0.

```
c = stripe.Customer()
c.default_payment_method = stripe.PaymentMethod(id="pm_456")
c.serialize(None)  # {}

c.default_payment_method = "pm_456"
c.serialize(None)  # {'default_payment_method': 'pm_456'}

c = stripe.Customer()
c.balance = 1000
c.invoice_settings = stripe.Customer.InvoiceSettings()
c.invoice_settings.default_payment_method = stripe.PaymentMethod(id="pm_123")
c.serialize(None)  # {'balance': 1000}
```

`UpdateableAPIResource.save` does `if updated_params:` before POST. Empty serialize means no HTTP call.

## Result

Object assign: `{}`. String assign: field kept. Nested `invoice_settings.default_payment_method` is dropped while `balance` is kept.

## Detection

PARTIAL. Request-body compare would flag the omitted field if the published client POSTed and the wire recorded it. Generated clients never call `serialize`. Until now `py-wire` hooked httpx, urllib, and aiohttp, not `requests`, which is Stripe's first sync client. `requests.Session.send` is now recorded.

Live 200 vs silent `save()` still needs a Stripe key or a local mock.

Do not count this as a new wild-drift row.
