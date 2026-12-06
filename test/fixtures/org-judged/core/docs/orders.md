# Orders

## List orders

`GET /v1/orders`

Returns the orders of the account, newest first.

## Retrieve an order

`GET /v1/orders/{id}`

This endpoint is deprecated and will be removed on 2027-03-01. Use the order list with a filter instead.

## Create an order

`POST /v1/orders`

Creates a draft order for a customer.
