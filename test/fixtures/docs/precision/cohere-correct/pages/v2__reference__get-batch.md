<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/get-batch.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: corrected copy: a curl fence added, as the HTML page shows one; each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Retrieve a batch

GET https://api.cohere.com/v2/batches/{id}

## Authentication

## Request

### Path parameters

- `id` (string, required)

### Headers

- `X-Client-Name` (string, optional)

## Response

### 200

- `batch` (Batch, required)

## Errors

### 400 Bad Request Error

- `message` (string, optional)

### 401 Unauthorized Error

- `message` (string, optional)

### 403 Forbidden Error

- `message` (string, optional)

### 404 Not Found Error

- `message` (string, optional)

### 500 Internal Server Error

- `message` (string, optional)

### 503 Service Unavailable Error

- `message` (string, optional)

## Types

### Batch

- `name` (string, required)
- `input_dataset_id` (string, required)
- `model` (string, required)
- `id` (string, optional)
- `creator_id` (string, optional)
- `org_id` (string, optional)
- `status` (enum, optional, default: BATCH_STATUS_UNSPECIFIED)
  - Allowed values: `BATCH_STATUS_UNSPECIFIED`, `BATCH_STATUS_QUEUED`, `BATCH_STATUS_IN_PROGRESS`, `BATCH_STATUS_CANCELING`, `BATCH_STATUS_COMPLETED`, `BATCH_STATUS_FAILED`, `BATCH_STATUS_CANCELED`
- `created_at` (string, optional)
- `updated_at` (string, optional)
- `output_dataset_id` (string, optional)
- `input_tokens` (string, optional)
- `output_tokens` (string, optional)
- `num_records` (integer, optional)
- `num_successful_records` (integer, optional)
- `num_failed_records` (integer, optional)
- `status_reason` (string, optional)

## Examples

```json
{
```

```curl
curl --request GET \
```

```python Default
import cohere
```

```typescript Default
import { CohereClient } from 'cohere-ai';
```

```go Default
package main
```

```java Default
import com.cohere.api.Cohere;
```

```ruby batches_retrieve_example
require 'uri'
```

```php batches_retrieve_example
<?php
```

```csharp batches_retrieve_example
using RestSharp;
```

```swift batches_retrieve_example
import Foundation
```