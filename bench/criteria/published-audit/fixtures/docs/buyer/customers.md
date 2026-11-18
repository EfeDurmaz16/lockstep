# Customers

## Fetch a customer (Node, correct)

```ts
import { Harbor } from "harbor-node";
const harbor = new Harbor({ apiKey: process.env.HARBOR_API_KEY! });
const customer = await harbor.customers.retrieve("cus_1");
console.log(customer.name);
```

## Fetch a customer (Node, plant D1: method from an old SDK)

```ts
import { Harbor } from "harbor-node";
const harbor = new Harbor({ apiKey: process.env.HARBOR_API_KEY! });
const customer = await harbor.customers.fetch("cus_1");
```

## Read the name (Node, plant D2: field renamed)

```ts
import { Harbor } from "harbor-node";
const harbor = new Harbor({ apiKey: process.env.HARBOR_API_KEY! });
const customer = await harbor.customers.retrieve("cus_1");
console.log(customer.full_name);
```

## Fetch a customer (Python, plant D3: keyword the SDK does not take)

```python
from harbor_py import Harbor
client = Harbor(api_key="sk_test")
customer = client.customers.get("cus_1", expand=True)
```
