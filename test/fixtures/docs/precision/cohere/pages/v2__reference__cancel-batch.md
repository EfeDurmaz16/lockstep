<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/cancel-batch.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Cancel a batch

POST https://api.cohere.com/v2/batches/{id}:cancel

## Authentication

## Request

### Path parameters

- `id` (string, required)

### Headers

- `X-Client-Name` (string, optional)

## Response

### 200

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

## Examples

```json
{}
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