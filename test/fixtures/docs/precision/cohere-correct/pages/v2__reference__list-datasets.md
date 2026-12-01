<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/list-datasets.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: corrected copy: a curl fence added, as the HTML page shows one; each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# List Datasets

GET https://api.cohere.com/v1/datasets

## Authentication

## Request

### Query parameters

- `datasetType` (string, optional)
- `before` (string, optional)
- `after` (string, optional)
- `limit` (double, optional)
- `offset` (double, optional)
- `validationStatus` (enum, optional)
  - Allowed values: `unknown`, `queued`, `processing`, `failed`, `validated`, `skipped`

### Headers

- `X-Client-Name` (string, optional)

## Response

### 200

- `datasets` (list of Dataset, optional)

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

### Dataset

- `id` (string, required)
- `name` (string, required)
- `created_at` (string, required)
- `updated_at` (string, required)
- `dataset_type` (enum, required)
  - Allowed values: `embed-input`, `embed-result`, `cluster-result`, `cluster-outliers`, `reranker-finetune-input`, `single-label-classification-finetune-input`, `chat-finetune-input`, `multi-label-classification-finetune-input`, `batch-chat-input`, `batch-openai-chat-input`, `batch-embed-v2-input`, `batch-chat-v2-input`
- `validation_status` (enum, required)
  - Allowed values: `unknown`, `queued`, `processing`, `failed`, `validated`, `skipped`
- `validation_error` (string, optional)
- `schema` (string, optional)
- `required_fields` (list of string, optional)
- `preserve_fields` (list of string, optional)
- `dataset_parts` (list of DatasetPart, optional)
- `validation_warnings` (list of string, optional)
- `parse_info` (ParseInfo, optional)
- `metrics` (Metrics, optional)

### DatasetPart

- `id` (string, required)
- `name` (string, required)
- `url` (string, optional)
- `index` (integer, optional)
- `size_bytes` (integer, optional)
- `num_rows` (integer, optional)
- `original_url` (string, optional)
- `samples` (list of string, optional)

### ParseInfo

- `separator` (string, optional)
- `delimiter` (string, optional)

### Metrics

- `finetune_dataset_metrics` (FinetuneDatasetMetrics, optional)

### FinetuneDatasetMetrics

- `trainable_token_count` (long, optional)
- `total_examples` (long, optional)
- `train_examples` (long, optional)
- `train_size_bytes` (long, optional)
- `eval_examples` (long, optional)
- `eval_size_bytes` (long, optional)
- `reranker_data_metrics` (RerankerDataMetrics, optional)
- `chat_data_metrics` (ChatDataMetrics, optional)
- `classify_data_metrics` (ClassifyDataMetrics, optional)

### RerankerDataMetrics

- `num_train_queries` (long, optional)
- `num_train_relevant_passages` (long, optional)
- `num_train_hard_negatives` (long, optional)
- `num_eval_queries` (long, optional)
- `num_eval_relevant_passages` (long, optional)
- `num_eval_hard_negatives` (long, optional)

### ChatDataMetrics

- `num_train_turns` (long, optional)
- `num_eval_turns` (long, optional)
- `preamble` (string, optional)

### ClassifyDataMetrics

- `label_metrics` (list of LabelMetric, optional)

### LabelMetric

- `total_examples` (long, optional)
- `label` (string, optional)
- `samples` (list of string, optional)

## Examples

```json
{
```

```go Cohere Go SDK
package main
```

```curl
curl --request GET \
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