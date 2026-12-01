<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/create-dataset.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Create a Dataset

POST https://api.cohere.com/v1/datasets

## Authentication

## Request

### Query parameters

- `name` (string, required)
- `type` (enum, required)
  - Allowed values: `embed-input`, `embed-result`, `cluster-result`, `cluster-outliers`, `reranker-finetune-input`, `single-label-classification-finetune-input`, `chat-finetune-input`, `multi-label-classification-finetune-input`, `batch-chat-input`, `batch-openai-chat-input`, `batch-embed-v2-input`, `batch-chat-v2-input`
- `keep_original_file` (boolean, optional)
- `skip_malformed_input` (boolean, optional)
- `keep_fields` (list of string, optional)
- `optional_fields` (list of string, optional)
- `text_separator` (string, optional)
- `csv_delimiter` (string, optional)

### Headers

- `X-Client-Name` (string, optional)

### Body (multipart/form-data)

- `data` (file, required)
- `eval_data` (file, optional)

## Response

### 200

- `id` (string, optional)

## Errors

### 400 Bad Request Error

- `message` (string, optional)
- `id` (string, optional)

### 401 Unauthorized Error

- `message` (string, optional)
- `id` (string, optional)

### 403 Forbidden Error

- `message` (string, optional)
- `id` (string, optional)

### 404 Not Found Error

- `message` (string, optional)
- `id` (string, optional)

### 422 Unprocessable Entity Error

- `message` (string, optional)
- `id` (string, optional)

### 429 Too Many Requests Error

- `message` (string, optional)
- `id` (string, optional)

### 498 Invalid Token Error

- `message` (string, optional)
- `id` (string, optional)

### 499 Client Closed Request Error

- `message` (string, optional)
- `id` (string, optional)

### 500 Internal Server Error

- `message` (string, optional)
- `id` (string, optional)

### 501 Not Implemented Error

- `message` (string, optional)
- `id` (string, optional)

### 503 Service Unavailable Error

- `message` (string, optional)
- `id` (string, optional)

### 504 Gateway Timeout Error

- `message` (string, optional)
- `id` (string, optional)

## Examples

```json
{
```

```json
{
```

```go Cohere Go SDK
package main
```

```python Sync
import cohere
```

```python Async
import cohere
```

```java Cohere java SDK
/* (C)2024 */
```

```typescript Cohere TypeScript SDK
import { CohereClient } from 'cohere-ai';
```

```ruby
require 'uri'
```

```php
<?php
```

```csharp
using RestSharp;
```

```swift
import Foundation
```