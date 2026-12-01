<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/chat-stream-v1.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Chat with Streaming Outputs (API V1)

POST https://api.cohere.com/v1/chat

## Authentication

## Request

### Headers

- `X-Client-Name` (string, optional)
- `Accepts` (enum, optional)
  - Allowed values: `text/event-stream`

### Body (application/json)

- `message` (string, required)
- `stream` (true, required)
- `model` (string, optional)
- `preamble` (string, optional)
- `chat_history` (list of Message, optional)
- `conversation_id` (string, optional)
- `prompt_truncation` (enum, optional)
  - Allowed values: `OFF`, `AUTO`, `AUTO_PRESERVE_ORDER`
- `documents` (list of map from string to string, optional)
- `citation_quality` (enum, optional)
  - Allowed values: `ENABLED`, `DISABLED`, `FAST`, `ACCURATE`, `OFF`
- `temperature` (double, optional)
- `max_tokens` (integer, optional)
- `max_input_tokens` (integer, optional)
- `k` (integer, optional, default: 0)
- `p` (double, optional, default: 0.75)
- `seed` (integer, optional)
- `stop_sequences` (list of string, optional)
- `frequency_penalty` (double, optional)
- `presence_penalty` (double, optional)
- `raw_prompting` (boolean, optional)
- `tools` (list of Tool, optional)
- `tool_results` (list of ToolResult, optional)
- `force_single_step` (boolean, optional)
- `response_format` (ResponseFormat, optional)
- `safety_mode` (enum, optional)
  - Allowed values: `CONTEXTUAL`, `STRICT`, `NONE`
- `connectors` (list of ChatConnector, optional, deprecated)
- `search_queries_only` (boolean, optional, deprecated)

## Response

### 200

  - `generation_id` (string, required)
  - `search_queries` (list of ChatSearchQuery, required)
  - `documents` (list of map from string to string, optional)
  - `search_results` (list of ChatSearchResult, optional)
  - `text` (string, required)
  - `citations` (list of ChatCitation, required)
  - `tool_calls` (list of ToolCall, required)
  - `text` (string, optional)
  - `finish_reason` (enum, required)
    - Allowed values: `COMPLETE`, `ERROR_LIMIT`, `MAX_TOKENS`, `ERROR`, `ERROR_TOXIC`
  - `response` (NonStreamedChatResponse, required)
  - `tool_call_delta` (ToolCallDelta, required)
  - `text` (string, optional)
  - `prompt` (string, optional)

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

### Message

  - `message` (string, required)
  - `tool_calls` (list of ToolCall, optional)
  - `message` (string, required)
  - `tool_calls` (list of ToolCall, optional)
  - `message` (string, required)
  - `tool_calls` (list of ToolCall, optional)
  - `tool_results` (list of ToolResult, optional)

### Tool

- `name` (string, required)
- `description` (string, required)
- `parameter_definitions` (map from string to ToolParameterDefinitions, optional)

### ToolResult

- `call` (ToolCall, required)
- `outputs` (list of map from string to any, required)

### ResponseFormat

  - `schema` (JSONResponseFormat-g7xopi, optional)

### ChatConnector

- `id` (string, required)
- `user_access_token` (string, optional)
- `continue_on_failure` (boolean, optional)
- `options` (ChatConnector-7ur0eu, optional)

### ChatSearchQuery

- `text` (string, required)
- `generation_id` (string, required)

### ChatSearchResult

- `connector` (ChatSearchResultConnector, required)
- `document_ids` (list of string, required)
- `search_query` (ChatSearchQuery, optional)
- `error_message` (string, optional)
- `continue_on_failure` (boolean, optional)

### ChatCitation

- `start` (integer, required)
- `end` (integer, required)
- `text` (string, required)
- `document_ids` (list of string, required)
- `type` (enum, optional)
  - Allowed values: `TEXT_CONTENT`, `PLAN`

### ToolCall

- `name` (string, required)
- `parameters` (map from string to any, required)

### NonStreamedChatResponse

- `text` (string, required)
- `generation_id` (string, optional)
- `response_id` (string, optional)
- `citations` (list of ChatCitation, optional)
- `documents` (list of map from string to string, optional)
- `is_search_required` (boolean, optional)
- `search_queries` (list of ChatSearchQuery, optional)
- `search_results` (list of ChatSearchResult, optional)
- `finish_reason` (enum, optional)
  - Allowed values: `COMPLETE`, `STOP_SEQUENCE`, `ERROR`, `ERROR_TOXIC`, `ERROR_LIMIT`, `USER_CANCEL`, `MAX_TOKENS`, `TIMEOUT`
- `tool_calls` (list of ToolCall, optional)
- `chat_history` (list of Message, optional)
- `meta` (ApiMeta, optional)

### ToolCallDelta

- `name` (string, optional)
- `index` (double, optional)
- `parameters` (string, optional)
- `text` (string, optional)

### ToolParameterDefinitions

- `type` (string, required)
- `description` (string, optional)
- `required` (boolean, optional, default: false)

### JSONResponseFormat-g7xopi

### ChatConnector-7ur0eu

### ChatSearchResultConnector

- `id` (string, required)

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
[
```

```go Streaming
package main
```

```typescript Streaming
import { CohereClient } from 'cohere-ai';
```

```java Streaming
/* (C)2024 */
```

```python Streaming
import cohere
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