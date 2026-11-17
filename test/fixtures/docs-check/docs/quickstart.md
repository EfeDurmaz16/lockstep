# Quickstart

Send your first message with `POST /v1/messages`.

## cURL

```bash
curl -X POST 'https://api.parcel.test/v1/messages' \
  -H 'Authorization: Bearer pk_test_123' \
  -H 'Content-Type: application/json' \
  -d '{
    "to": "ada@example.com",
    "subject": "Hello",
    "priority": "high"
  }'
```

## Node.js

```ts
import { Parcel } from "parcel-sdk";

const parcel = new Parcel({ apiKey: process.env.PARCEL_API_KEY });

const message = await parcel.messages.send({
  to: "ada@example.com",
  subject: "Hello",
});
console.log(message.id, message.status);
```

## Python

```python
from parcel import Parcel

client = Parcel(api_key="pk_test_123")

message = client.messages.send(to="ada@example.com", subject="Hello", priority="normal")
print(message["id"])
```

## Response

```json
{
  "id": "msg_01",
  "to": "ada@example.com",
  "subject": "Hello",
  "status": "queued",
  "created_at": "2026-11-17T09:00:00Z"
}
```

## Go

```go
client := parcel.NewClient("pk_test_123")
msg, err := client.Messages.Send(ctx, &parcel.SendParams{To: "ada@example.com", Subject: "Hello"})
```
