<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/parse.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Parse

POST https://api.cohere.com/v2/parse

## Authentication

## Request

### Headers

- `X-Client-Name` (string, optional)

### Body (application/json)

- `model` (string, required)
- `document` (ParseDocument, required)
- `output_format` (enum, optional, default: markdown)
  - Allowed values: `blocks`, `markdown`

## Response

### 200

- `id` (string, required)
- `pages` (list of ParsePage, required)
- `meta` (ApiMeta, optional)
- `finish_reason` (enum, optional)
  - Allowed values: `COMPLETE`, `STOP_SEQUENCE`, `MAX_TOKENS`, `TOOL_CALL`, `ERROR`, `TIMEOUT`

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

### ParseDocument

- `type` (enum, required)
  - Allowed values: `image_url`
- `image_url` (string, required)

### ParsePage

  - `blocks` (list of ParseBlock, required)
  - `index` (integer, required)
  - `index` (integer, required)
  - `markdown` (ParseMarkdownPage, required)

### ApiMeta

- `api_version` (ApiMetaApiVersion, optional)
- `billed_units` (ApiMetaBilledUnits, optional)
- `tokens` (ApiMetaTokens, optional)
- `cached_tokens` (double, optional)
- `warnings` (list of string, optional)

### ParseBlock

  - `text` (ParseTextBlock, required)
  - `image` (ParseImageBlock, required)
  - `table` (ParseTableBlock, required)

### ParseMarkdownPage

- `content` (string, required)
- `images` (list of ParseImageBlock, optional)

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

### ParseTextBlock

- `content` (string, required)

### ParseImageBlock

- `id` (string, required)
- `description` (string, required)
- `category` (enum, required)
  - Allowed values: `other`, `flowchart`, `logo`, `signature`
- `bounding_box` (ParseBoundingBox, required)
- `bounding_box_normalized` (ParseBoundingBoxNormalized, required)

### ParseTableBlock

- `type` (enum, required)
  - Allowed values: `html`
- `html` (string, required)
- `bounding_box` (ParseBoundingBox, required)
- `bounding_box_normalized` (ParseBoundingBoxNormalized, required)
- `title` (string, optional)
- `description` (string, optional)

### ParseBoundingBox

- `top_left_x` (integer, required)
- `top_left_y` (integer, required)
- `bottom_right_x` (integer, required)
- `bottom_right_y` (integer, required)

### ParseBoundingBoxNormalized

- `top_left_x` (double, required)
- `top_left_y` (double, required)
- `bottom_right_x` (double, required)
- `bottom_right_y` (double, required)

## Examples

### Markdown

```json
{
```

```json
{
```

```go Markdown
package main
```

```typescript Markdown
import { CohereClient } from 'cohere-ai';
```

```python Markdown
import cohere
```

```python Markdown (async)
import asyncio
```

```java Markdown
package parsev2post; /* (C)2024 */
```

```ruby Markdown
require 'uri'
```

```php Markdown
<?php
```

```csharp Markdown
using RestSharp;
```

```swift Markdown
import Foundation
```

### Blocks

```json
{
```

```json
{
```

```go Blocks
package main
```

```typescript Blocks
import { CohereClient } from 'cohere-ai';
```

```python Blocks
import cohere
```

```python Blocks (async)
import asyncio
```

```java Blocks
package parsev2post; /* (C)2024 */
```

```ruby Blocks
require 'uri'
```

```php Blocks
<?php
```

```csharp Blocks
using RestSharp;
```

```swift Blocks
import Foundation
```