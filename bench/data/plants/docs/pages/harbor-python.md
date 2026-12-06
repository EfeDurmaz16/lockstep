# Harbor API from Python

The SDK is `harbor_py`. Calls the SDK does not wrap use `requests`.

## Get an order with the SDK

```python
import os
from harbor_py import Harbor

client = Harbor(api_key=os.environ["HARBOR_API_KEY"])
order = client.orders.get("ord_1")
print(order["created_at"])
```

## List paid orders

```python
import os
import requests

headers = {"Authorization": f"Bearer {os.environ['HARBOR_API_KEY']}"}
page = requests.get("https://api.harbor.test/v1/orders?status=paid&limit=10", headers=headers).json()
```

## Create an order

```python
order = requests.post("https://api.harbor.test/v1/orders", headers=headers, json={"customer_id": "cus_1", "status": "draft"}).json()
```

## Create a customer

```python
customer = requests.post("https://api.harbor.test/v1/customers", headers=headers, json={"email": "ada@example.com", "name": "Ada Lovelace"}).json()
```

## Rename a customer

```python
customer = requests.patch("https://api.harbor.test/v1/customers/cus_1", headers=headers, json={"name": "Ada King"}).json()
```

## List the items of an order

```python
items = requests.get("https://api.harbor.test/v1/orders/ord_1/items", headers=headers).json()
```

## Add an item

```python
item = requests.post("https://api.harbor.test/v1/orders/ord_1/items", headers=headers, json={"sku": "sku_1", "quantity": 2}).json()
```

<!-- control-slot -->
