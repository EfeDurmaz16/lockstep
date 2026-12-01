<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/create-embed-job.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: corrected copy: a curl fence added, as the HTML page shows one; each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Create an Embed Job

POST https://api.cohere.com/v1/embed-jobs

## Authentication

## Request

### Headers

- `X-Client-Name` (string, optional)

### Body (application/json)

- `model` (string, required)
- `dataset_id` (string, required)
- `input_type` (enum, required)
  - Allowed values: `search_document`, `search_query`, `classification`, `clustering`, `image`
- `name` (string, optional)
- `embedding_types` (list of enum, optional)
  - Allowed values: `float`, `int8`, `uint8`, `binary`, `ubinary`, `base64`
- `truncate` (enum, optional, default: END)
  - Allowed values: `START`, `END`

## Response

### 200

- `job_id` (string, required)
- `meta` (ApiMeta, optional)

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

## Types

### ApiMeta

- `api_version` (ApiMetaApiVersion, optional)
- `billed_units` (ApiMetaBilledUnits, optional)
- `tokens` (ApiMetaTokens, optional)
- `cached_tokens` (double, optional)
- `warnings` (list of string, optional)

### ApiMetaApiVersion

- `version` (string, required)
- `is_deprecated` (boolean, optional)
- `is_experimental` (boolean, optional)

### ApiMetaBilledUnits

- `images` (double, optional)
- `input_tokens` (double, optional)
- `image_tokens` (double, optional)
- `text_tokens` (double, optional)
- `output_tokens` (double, optional)
- `search_units` (double, optional)
- `classifications` (double, optional)
- `pages` (double, optional)

### ApiMetaTokens

- `input_tokens` (double, optional)
- `output_tokens` (double, optional)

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

```curl
curl --request POST \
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