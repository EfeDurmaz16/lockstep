# Harbor API from TypeScript

The SDK is `harbor-node`. Calls the SDK does not wrap use `fetch`.

## Get an order with the SDK

```ts
import { Harbor } from "harbor-node";
const harbor = new Harbor({ apiKey: process.env.HARBOR_API_KEY! });
const order = await harbor.orders.retrieve("ord_1");
console.log(order.created_at);
```

## List paid orders

```ts
const res = await fetch("https://api.harbor.test/v1/orders?status=paid&limit=10", {
  headers: { Authorization: `Bearer ${process.env.HARBOR_API_KEY}` },
});
const page = await res.json();
```

## Create an order

```ts
const res = await fetch("https://api.harbor.test/v1/orders", {
  method: "POST",
  headers: { Authorization: `Bearer ${process.env.HARBOR_API_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ customer_id: "cus_1", status: "draft" }),
});
```

## Create a customer

```ts
const res = await fetch("https://api.harbor.test/v1/customers", {
  method: "POST",
  headers: { Authorization: `Bearer ${process.env.HARBOR_API_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ email: "ada@example.com", name: "Ada Lovelace" }),
});
```

## Rename a customer

```ts
const res = await fetch("https://api.harbor.test/v1/customers/cus_1", {
  method: "PATCH",
  headers: { Authorization: `Bearer ${process.env.HARBOR_API_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Ada King" }),
});
```

## List the items of an order

```ts
const res = await fetch("https://api.harbor.test/v1/orders/ord_1/items", {
  headers: { Authorization: `Bearer ${process.env.HARBOR_API_KEY}` },
});
```

## Add an item

```ts
const res = await fetch("https://api.harbor.test/v1/orders/ord_1/items", {
  method: "POST",
  headers: { Authorization: `Bearer ${process.env.HARBOR_API_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ sku: "sku_1", quantity: 2 }),
});
```

<!-- control-slot -->
