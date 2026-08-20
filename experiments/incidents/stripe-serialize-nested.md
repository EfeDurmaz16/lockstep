# stripe-python serialize drops nested APIResource

Not added to the wild-drift 70.

## Hypothesis

`StripeObject.serialize` skips any value that is a `stripe.APIResource`. A nested object the HTTP API would accept never leaves the client.

## Method

Offline on `stripe==12.0.0` (no Stripe key):

```
card = stripe.Card.construct_from({"id": "card_1", "object": "card", "last4": "4242"}, "sk_test_x")
customer = stripe.Customer.construct_from({"id": "cus_1", "object": "customer", "name": "Ada"}, "sk_test_x")
customer.default_source = card
customer.name = "Ada Lovelace"
customer.serialize(None)
```

## Result

Serialized keys: `name` only. `default_source` is absent.

A plain unsaved `metadata` dict is kept. The lie is the nested resource, not all nesting.

## Detection

Lockstep compare would flag a missing request-body field if HTTP sent `default_source` and the client body omitted it. That run still needs a Stripe key. Offline proof is the serializer, not a live 400.

Do not count this as a new wild-drift row.
