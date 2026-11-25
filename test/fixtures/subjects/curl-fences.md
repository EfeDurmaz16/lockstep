
## Plain HTTP

The same call with curl, through the variables the kit documents:

```sh
curl -s -H "Authorization: Bearer $HARBOR_API_KEY" "$HARBOR_BASE_URL/v1/customers/cus_1"
```

Output:

```json
{"id":"cus_1","email":"ada@example.com","name":"Ada","phone":null,"created_at":"2026-11-18T00:00:00Z"}
```

With the API's address written out:

```bash
$ curl -s \
    -X POST \
    -H "Authorization: Bearer $HARBOR_API_KEY" \
    -H "Content-Type: application/json" \
    -d '{"email":"b@example.com","name":"B"}' \
    http://127.0.0.1:8788/v1/customers
```

An example that addresses another host is never run:

```sh
curl -s https://elsewhere.example.com/v1/customers
```

An example with an option that reads a file is never run:

```sh
curl -s -d @/etc/hosts "$HARBOR_BASE_URL/v1/customers"
```

A shell example that is neither curl nor the kit's command:

```sh
wget "$HARBOR_BASE_URL/v1/customers"
```

```go
// A Go fence is not an example of this subject.
client := harbor.NewClient()
```

```ts
// unrunnable: needs a real account
const nothing: number = 1;
console.log(JSON.stringify(nothing));
```

An example that never calls the API:

```ts
console.log(JSON.stringify({ ok: true }));
```

An example that does not typecheck:

```ts
const order = await client.orders.get(12345);
console.log(JSON.stringify(order));
```
