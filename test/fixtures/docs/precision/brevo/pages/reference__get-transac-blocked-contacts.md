<!-- lockstep fixture
site: developers.brevo.com (Fern)
url: https://developers.brevo.com/reference/get-transac-blocked-contacts.md
recorded: 2026-12-01
license: excerpt of Brevo's public API reference, copyright Brevo. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Get the list of blocked or unsubscribed transactional contacts

GET https://api.brevo.com/v3/smtp/blockedContacts

## Authentication

## Request

### Query parameters

- `startDate` (string, optional)
- `endDate` (string, optional)
- `limit` (long, optional, default: 50)
- `offset` (long, optional, default: 0)
- `senders` (list of string, optional)
- `sort` (enum, optional, default: desc)
  - Allowed values: `asc`, `desc`

## Response

### 200

- `contacts` (list of SmtpBlockedContactsGetResponsesContentApplicationJsonSchemaContactsItems, optional)
- `count` (long, optional)

## Errors

### 400 Bad Request Error

- `code` (enum, required)
  - Allowed values: `invalid_parameter`, `missing_parameter`, `out_of_range`, `campaign_processing`, `campaign_sent`, `document_not_found`, `not_enough_credits`, `permission_denied`, `duplicate_parameter`, `duplicate_request`, `method_not_allowed`, `unauthorized`, `account_under_validation`, `not_acceptable`, `bad_request`, `unprocessable_entity`, `Domain does not exist`, `Contact email not found`, `Attribute not found`, `Category id not found`, `Invalid parameters passed`, `Record(s) for identifier not found`, `Returned when query params are invalid`, `Returned when invalid data posted`, `Feed not found`, `Campaign ID not found`, `api-key not found`, `DMARC policy requires domain authentication`, `DNS records not properly configured`, `Invalid OTP code provided`, `OTP code has expired`, `Domain already exists in your account`, `The sum of all IP weights must equal 100`, `Authentication failed`, `Insufficient credits`, `Request already processed`
- `message` (string, required)

## Types

### SmtpBlockedContactsGetResponsesContentApplicationJsonSchemaContactsItems

- `blockedAt` (string, required)
- `email` (string, required)
- `reason` (SmtpBlockedContactsGetResponsesContentApplicationJsonSchemaContactsItemsReason, required)
- `senderEmail` (string, required, nullable)

### SmtpBlockedContactsGetResponsesContentApplicationJsonSchemaContactsItemsReason

- `code` (enum, optional)
  - Allowed values: `unsubscribedViaMA`, `unsubscribedViaEmail`, `adminBlocked`, `unsubscribedViaApi`, `hardBounce`, `contactFlaggedAsSpam`
- `message` (string, optional)

## Examples

```json
{
```

```python response
import requests
```

```javascript response
const url = 'https://api.brevo.com/v3/smtp/blockedContacts';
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