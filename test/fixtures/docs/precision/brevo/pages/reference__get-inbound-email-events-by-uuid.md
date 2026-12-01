<!-- lockstep fixture
site: developers.brevo.com (Fern)
url: https://developers.brevo.com/reference/get-inbound-email-events-by-uuid.md
recorded: 2026-12-01
license: excerpt of Brevo's public API reference, copyright Brevo. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Fetch all events history for one particular received email.

GET https://api.brevo.com/v3/inbound/events/{uuid}

## Authentication

## Request

### Path parameters

- `uuid` (string, required)

## Response

### 200

- `attachments` (list of InboundEventsUuidGetResponsesContentApplicationJsonSchemaAttachmentsItems, optional)
- `deliveredAt` (datetime, optional, nullable)
- `logs` (list of InboundEventsUuidGetResponsesContentApplicationJsonSchemaLogsItems, optional)
- `messageId` (string, optional)
- `receivedAt` (datetime, optional)
- `recipient` (string, optional)
- `sender` (string, optional)
- `subject` (string, optional)

## Errors

### 400 Bad Request Error

- `code` (enum, required)
  - Allowed values: `invalid_parameter`, `missing_parameter`, `out_of_range`, `campaign_processing`, `campaign_sent`, `document_not_found`, `not_enough_credits`, `permission_denied`, `duplicate_parameter`, `duplicate_request`, `method_not_allowed`, `unauthorized`, `account_under_validation`, `not_acceptable`, `bad_request`, `unprocessable_entity`, `Domain does not exist`, `Contact email not found`, `Attribute not found`, `Category id not found`, `Invalid parameters passed`, `Record(s) for identifier not found`, `Returned when query params are invalid`, `Returned when invalid data posted`, `Feed not found`, `Campaign ID not found`, `api-key not found`, `DMARC policy requires domain authentication`, `DNS records not properly configured`, `Invalid OTP code provided`, `OTP code has expired`, `Domain already exists in your account`, `The sum of all IP weights must equal 100`, `Authentication failed`, `Insufficient credits`, `Request already processed`
- `message` (string, required)

### 404 Not Found Error

- `message` (string, required)
- `code` (string, optional)

## Types

### InboundEventsUuidGetResponsesContentApplicationJsonSchemaAttachmentsItems

- `contentId` (string, optional)
- `contentLength` (integer, optional)
- `contentType` (string, optional)
- `name` (string, optional)

### InboundEventsUuidGetResponsesContentApplicationJsonSchemaLogsItems

- `date` (datetime, optional)
- `type` (enum, optional)
  - Allowed values: `received`, `processed`, `webhookFailed`, `webhookDelivered`

## Examples

```json
{
```

```python response
import requests
```

```javascript response
const url = 'https://api.brevo.com/v3/inbound/events/uuid';
```

```go response
package main
```

```ruby response
require 'uri'
```

```java response
import com.mashape.unirest.http.HttpResponse;
```

```php response
<?php
```

```csharp response
using RestSharp;
```

```swift response
import Foundation
```