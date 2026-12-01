<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/create-batch.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Create a batch

POST https://api.cohere.com/v2/batches

## Authentication

## Request

### Headers

- `X-Client-Name` (string, optional)

### Body (application/json)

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

```json
{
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
/* (C)2024 */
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