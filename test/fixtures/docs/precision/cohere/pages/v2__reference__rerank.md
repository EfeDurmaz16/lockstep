<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/rerank.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Rerank API (v2)

POST https://api.cohere.com/v2/rerank

## Authentication

## Request

### Headers

- `X-Client-Name` (string, optional)

### Body (application/json)

- `model` (string, required)
- `query` (string, required)
- `documents` (list of string, required)
- `top_n` (integer, optional)
- `max_tokens_per_doc` (integer, optional)
- `relevant_spans` (RerankRelevantSpans, optional)
- `priority` (integer, optional, default: 0)

## Response

### 200

- `results` (list of V2RerankPostResponsesContentApplicationJsonSchemaResultsItems, required)
- `id` (string, optional)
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

### RerankRelevantSpans

- `mode` (enum, required)
  - Allowed values: `enabled`, `disabled`
- `threshold` (double, optional, default: 0.1)
- `max_spans` (integer, optional)

### V2RerankPostResponsesContentApplicationJsonSchemaResultsItems

- `index` (integer, required)
- `relevance_score` (double, required)
- `relevant_spans` (list of RerankRelevantSpanResponse, optional)

### ApiMeta

- `api_version` (ApiMetaApiVersion, optional)
- `billed_units` (ApiMetaBilledUnits, optional)
- `tokens` (ApiMetaTokens, optional)
- `cached_tokens` (double, optional)
- `warnings` (list of string, optional)

### RerankRelevantSpanResponse

- `start` (integer, required)
- `end` (integer, required)
- `score` (double, required)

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

```typescript Cohere TypeScript SDK
import { CohereClient } from 'cohere-ai';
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

```go
package main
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