<!-- lockstep fixture
site: developers.brevo.com (Fern)
url: https://developers.brevo.com/reference/get-aggregated-smtp-report.md
recorded: 2026-12-01
license: excerpt of Brevo's public API reference, copyright Brevo. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Get your transactional email activity aggregated over a period of time

GET https://api.brevo.com/v3/smtp/statistics/aggregatedReport

## Authentication

## Request

### Query parameters

- `startDate` (string, optional)
- `endDate` (string, optional)
- `days` (long, optional)
- `tag` (string, optional)

## Response

### 200

- `blocked` (long, optional)
- `clicks` (long, optional)
- `delivered` (long, optional)
- `hardBounces` (long, optional)
- `invalid` (long, optional)
- `opens` (long, optional)
- `range` (string, optional)
- `requests` (long, optional)
- `softBounces` (long, optional)
- `spamReports` (long, optional)
- `uniqueClicks` (long, optional)
- `uniqueOpens` (long, optional)
- `unsubscribed` (long, optional)

## Errors

### 400 Bad Request Error

- `code` (enum, required)
  - Allowed values: `invalid_parameter`, `missing_parameter`, `out_of_range`, `campaign_processing`, `campaign_sent`, `document_not_found`, `not_enough_credits`, `permission_denied`, `duplicate_parameter`, `duplicate_request`, `method_not_allowed`, `unauthorized`, `account_under_validation`, `not_acceptable`, `bad_request`, `unprocessable_entity`, `Domain does not exist`, `Contact email not found`, `Attribute not found`, `Category id not found`, `Invalid parameters passed`, `Record(s) for identifier not found`, `Returned when query params are invalid`, `Returned when invalid data posted`, `Feed not found`, `Campaign ID not found`, `api-key not found`, `DMARC policy requires domain authentication`, `DNS records not properly configured`, `Invalid OTP code provided`, `OTP code has expired`, `Domain already exists in your account`, `The sum of all IP weights must equal 100`, `Authentication failed`, `Insufficient credits`, `Request already processed`
- `message` (string, required)

## Examples

```json
{
```

```python response
import requests
```

```javascript response
const url = 'https://api.brevo.com/v3/smtp/statistics/aggregatedReport';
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