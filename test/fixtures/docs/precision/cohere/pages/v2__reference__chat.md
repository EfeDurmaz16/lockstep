<!-- lockstep fixture
site: docs.cohere.com (Fern)
url: https://docs.cohere.com/v2/reference/chat.md
recorded: 2026-12-01
license: excerpt of Cohere's public API reference, copyright Cohere. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Chat

POST https://api.cohere.com/v2/chat

## Authentication

## Request

### Headers

- `X-Client-Name` (string, optional)

### Body (application/json)

- `stream` (false, required)
- `model` (string, required)
- `messages` (list of ChatMessageV2, required)
- `tools` (list of ToolV2, optional)
- `documents` (list of V2ChatPostRequestBodyContentApplicationJsonSchemaDocumentsItems, optional)
- `citation_options` (CitationOptions, optional)
- `response_format` (ResponseFormatV2, optional)
- `safety_mode` (enum, optional)
  - Allowed values: `CONTEXTUAL`, `STRICT`, `OFF`
- `max_tokens` (integer, optional)
- `stop_sequences` (list of string, optional)
- `temperature` (double, optional)
- `seed` (integer, optional)
- `frequency_penalty` (double, optional)
- `presence_penalty` (double, optional)
- `k` (integer, optional, default: 0)
- `p` (double, optional, default: 0.75)
- `logprobs` (boolean, optional)
- `tool_choice` (enum, optional)
  - Allowed values: `REQUIRED`, `NONE`
- `thinking` (Thinking, optional)
- `priority` (integer, optional, default: 0)
- `strict_tools` (boolean, optional)

## Response

### 200

- `id` (string, required)
- `finish_reason` (enum, required)
  - Allowed values: `COMPLETE`, `STOP_SEQUENCE`, `MAX_TOKENS`, `TOOL_CALL`, `ERROR`, `TIMEOUT`
- `message` (AssistantMessageResponse, required)
- `usage` (Usage, optional)
- `logprobs` (list of LogprobItem, optional)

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

### ChatMessageV2

  - `content` (ChatMessageV2DiscriminatorMappingUserContent, required)
  - `citations` (list of Citation, optional)
  - `content` (AssistantMessageV2Content, optional)
  - `tool_calls` (list of ToolCallV2, optional)
  - `tool_plan` (string, optional)
  - `content` (ChatMessageV2DiscriminatorMappingSystemContent, required)
  - `content` (ChatMessageV2DiscriminatorMappingToolContent, required)
  - `tool_call_id` (string, required)

### ToolV2

- `type` (enum, required)
  - Allowed values: `function`
- `function` (ToolV2Function, optional)

### V2ChatPostRequestBodyContentApplicationJsonSchemaDocumentsItems

### CitationOptions

- `mode` (enum, optional)
  - Allowed values: `ENABLED`, `DISABLED`, `FAST`, `ACCURATE`, `OFF`

### ResponseFormatV2

  - `json_schema` (JsonResponseFormatV2-uu9wid, optional)

### Thinking

- `type` (enum, required)
  - Allowed values: `enabled`, `disabled`
- `token_budget` (integer, optional)

### AssistantMessageResponse

- `role` (enum, required)
  - Allowed values: `assistant`
- `tool_calls` (list of ToolCallV2, optional)
- `tool_plan` (string, optional)
- `content` (list of AssistantMessageResponseContentItems, optional)
- `citations` (list of Citation, optional)

### Usage

- `billed_units` (UsageBilledUnits, optional)
- `tokens` (UsageTokens, optional)
- `cached_tokens` (double, optional)

### LogprobItem

- `token_ids` (list of integer, required)
- `text` (string, optional)
- `logprobs` (list of double, optional)

### ChatMessageV2DiscriminatorMappingUserContent

### Citation

- `start` (integer, optional)
- `end` (integer, optional)
- `text` (string, optional)
- `sources` (list of Source, optional)
- `content_index` (integer, optional)
- `type` (enum, optional)
  - Allowed values: `TEXT_CONTENT`, `THINKING_CONTENT`, `PLAN`

### AssistantMessageV2Content

### ToolCallV2

- `id` (string, required)
- `type` (enum, required)
  - Allowed values: `function`
- `function` (ToolCallV2Function, optional)

### ChatMessageV2DiscriminatorMappingSystemContent

### ChatMessageV2DiscriminatorMappingToolContent

### ToolV2Function

- `name` (string, required)
- `parameters` (ToolV2-6eoehf, required)
- `description` (string, optional)

### Document

- `data` (Document-qmvpd9, required)
- `id` (string, optional)

### JsonResponseFormatV2-uu9wid

### AssistantMessageResponseContentItems

  - `text` (string, required)
  - `thinking` (string, required)

### UsageBilledUnits

- `input_tokens` (double, optional)
- `output_tokens` (double, optional)
- `search_units` (double, optional)
- `classifications` (double, optional)

### UsageTokens

- `input_tokens` (double, optional)
- `output_tokens` (double, optional)

### Content

  - `text` (string, required)
  - `image_url` (ImageUrl, required)

### Source

  - `id` (string, optional)
  - `tool_output` (map from string to any, optional)
  - `document` (map from string to any, optional)
  - `id` (string, optional)

### ChatMessageV2DiscriminatorMappingAssistantContentOneOf1Items

  - `text` (string, required)
  - `thinking` (string, required)

### ToolCallV2Function

- `name` (string, optional)
- `arguments` (string, optional)

### ChatMessageV2DiscriminatorMappingSystemContentOneOf1Items

  - `text` (string, required)

### ToolContent

  - `text` (string, required)
  - `document` (Document, required)

### ToolV2-6eoehf

### Document-qmvpd9

### ImageUrl

- `url` (string, required)
- `detail` (enum, optional)
  - Allowed values: `auto`, `low`, `high`

## Examples

### Default

```json
{
```

```json
{
```

```typescript Default
const { CohereClientV2 } = require('cohere-ai');
```

```python Default
import cohere
```

```python Async
import cohere
```

```go Default
package main
```

```java Default
/* (C)2024 */
```

```ruby Default
require 'uri'
```

```php Default
<?php
```

```csharp Default
using RestSharp;
```

```swift Default
import Foundation
```

### Documents

```json
{
```

```json
{
```

```typescript Documents
const { CohereClientV2 } = require('cohere-ai');
```

```python Documents
import cohere
```

```java Documents
/* (C)2024 */
```

```go Documents
package main
```

```ruby Documents
require 'uri'
```

```php Documents
<?php
```

```csharp Documents
using RestSharp;
```

```swift Documents
import Foundation
```

### Tools

```json
{
```

```json
{
```

```typescript Tools
const { CohereClientV2 } = require('cohere-ai');
```

```python Tools
import cohere
```

```java Tools
/* (C)2024 */
```

```go Tools
package main
```

```ruby Tools
require 'uri'
```

```php Tools
<?php
```

```csharp Tools
using RestSharp;
```

```swift Tools
import Foundation
```

### Images

```json
{
```

```json
{
```

```typescript Images
const { CohereClientV2 } = require('cohere-ai');
```

```python Images
import cohere
```

```java Images
/* (C)2024 */
```

```go Images
package main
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