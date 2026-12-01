<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/embed.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Embed API (v2)

POST https://api.cohere.com/v2/embed

## Authentication

## Request

### Headers

- `X-Client-Name` (string, optional)

### Body (application/json)

- `model` (string, required)
- `input_type` (enum, required)
  - Allowed values: `search_document`, `search_query`, `classification`, `clustering`, `image`
- `texts` (list of string, optional)
- `images` (list of string, optional)
- `inputs` (list of EmbedInput, optional)
- `max_tokens` (integer, optional)
- `output_dimension` (integer, optional)
- `embedding_types` (list of enum, optional, default: ["float"])
  - Allowed values: `float`, `int8`, `uint8`, `binary`, `ubinary`, `base64`
- `truncate` (enum, optional, default: END)
  - Allowed values: `NONE`, `START`, `END`
- `priority` (integer, optional, default: 0)

## Response

### 200

- `id` (string, required)
- `embeddings` (EmbedByTypeResponseEmbeddings, required)
- `texts` (list of string, optional)
- `images` (list of Image, optional)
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

### EmbedInput

- `content` (list of EmbedContent, required)

### EmbedByTypeResponseEmbeddings

- `float` (list of list of double, optional)
- `int8` (list of list of integer, optional)
- `uint8` (list of list of integer, optional)
- `binary` (list of list of integer, optional)
- `ubinary` (list of list of integer, optional)
- `base64` (list of string, optional)

### Image

- `width` (long, required)
- `height` (long, required)
- `format` (string, required)
- `bit_depth` (long, required)

### ApiMeta

- `api_version` (ApiMetaApiVersion, optional)
- `billed_units` (ApiMetaBilledUnits, optional)
- `tokens` (ApiMetaTokens, optional)
- `cached_tokens` (double, optional)
- `warnings` (list of string, optional)

### EmbedContent

  - `image_url` (EmbedImageUrl, optional)
  - `text` (string, optional)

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

### EmbedImageUrl

- `url` (string, required)

## Examples

### Texts

```json
{
```

```json
{
```

```go Texts
package main
```

```typescript Texts
import { CohereClient } from 'cohere-ai';
```

```python Texts
import cohere
```

```python Texts (async)
import cohere
```

```java Texts
package embedv2post; /* (C)2024 */
```

```ruby Texts
require 'uri'
```

```php Texts
<?php
```

```csharp Texts
using RestSharp;
```

```swift Texts
import Foundation
```

### Images

```json
{
```

```json
{
```

```go Images
package main
```

```typescript Images
import { CohereClient } from 'cohere-ai';
```

```python Images
import cohere
```

```java Images
package embedv2post; /* (C)2024 */
```

```ruby Images
require 'uri'
```

```php Images
<?php
```

```csharp Images
using RestSharp;
```

```swift Images
import Foundation
```