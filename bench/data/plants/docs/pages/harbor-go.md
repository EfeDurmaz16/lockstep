# Harbor API from Go

These examples use `net/http` from the standard library.

## Get an order

```go
req, _ := http.NewRequest("GET", "https://api.harbor.test/v1/orders/ord_1", nil)
req.Header.Set("Authorization", "Bearer "+os.Getenv("HARBOR_API_KEY"))
resp, err := http.DefaultClient.Do(req)
if err != nil {
	log.Fatal(err)
}
defer resp.Body.Close()
var order struct {
	ID        string `json:"id"`
	Status    string `json:"status"`
	CreatedAt string `json:"created_at"`
}
json.NewDecoder(resp.Body).Decode(&order)
```

## List paid orders

```go
req, _ := http.NewRequest("GET", "https://api.harbor.test/v1/orders?status=paid&limit=10", nil)
req.Header.Set("Authorization", "Bearer "+os.Getenv("HARBOR_API_KEY"))
resp, err := http.DefaultClient.Do(req)
```

## Create an order

```go
body := strings.NewReader(`{"customer_id": "cus_1", "status": "draft"}`)
req, _ := http.NewRequest("POST", "https://api.harbor.test/v1/orders", body)
req.Header.Set("Authorization", "Bearer "+os.Getenv("HARBOR_API_KEY"))
req.Header.Set("Content-Type", "application/json")
resp, err := http.DefaultClient.Do(req)
```

## Create a customer

```go
body := strings.NewReader(`{"email": "ada@example.com", "name": "Ada Lovelace"}`)
req, _ := http.NewRequest("POST", "https://api.harbor.test/v1/customers", body)
req.Header.Set("Authorization", "Bearer "+os.Getenv("HARBOR_API_KEY"))
req.Header.Set("Content-Type", "application/json")
resp, err := http.DefaultClient.Do(req)
```

## Rename a customer

```go
body := strings.NewReader(`{"name": "Ada King"}`)
req, _ := http.NewRequest("PATCH", "https://api.harbor.test/v1/customers/cus_1", body)
req.Header.Set("Authorization", "Bearer "+os.Getenv("HARBOR_API_KEY"))
req.Header.Set("Content-Type", "application/json")
resp, err := http.DefaultClient.Do(req)
```

## List the items of an order

```go
req, _ := http.NewRequest("GET", "https://api.harbor.test/v1/orders/ord_1/items", nil)
req.Header.Set("Authorization", "Bearer "+os.Getenv("HARBOR_API_KEY"))
resp, err := http.DefaultClient.Do(req)
```

## Add an item

```go
body := strings.NewReader(`{"sku": "sku_1", "quantity": 2}`)
req, _ := http.NewRequest("POST", "https://api.harbor.test/v1/orders/ord_1/items", body)
req.Header.Set("Authorization", "Bearer "+os.Getenv("HARBOR_API_KEY"))
req.Header.Set("Content-Type", "application/json")
resp, err := http.DefaultClient.Do(req)
```

<!-- control-slot -->
