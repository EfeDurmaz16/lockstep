<!-- lockstep fixture
site: developers.brevo.com (Fern)
url: https://developers.brevo.com/reference/get-scheduled-email-by-id.md
recorded: 2026-12-01
license: excerpt of Brevo's public API reference, copyright Brevo. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Fetch scheduled emails by batchId or messageId

GET https://api.brevo.com/v3/smtp/emailStatus/{identifier}

## Authentication

## Request

### Path parameters

- `identifier` (string, required)

### Query parameters

- `startDate` (date, optional)
- `endDate` (date, optional)
- `sort` (enum, optional, default: desc)
  - Allowed values: `asc`, `desc`
- `status` (enum, optional)
  - Allowed values: `processed`, `inProgress`, `queued`
- `limit` (long, optional, default: 100)
- `offset` (long, optional, default: 0)

## Response

### 200

## Errors

### 400 Bad Request Error

- `code` (enum, required)
  - Allowed values: `invalid_parameter`, `missing_parameter`, `out_of_range`, `campaign_processing`, `campaign_sent`, `document_not_found`, `not_enough_credits`, `permission_denied`, `duplicate_parameter`, `duplicate_request`, `method_not_allowed`, `unauthorized`, `account_under_validation`, `not_acceptable`, `bad_request`, `unprocessable_entity`, `Domain does not exist`, `Contact email not found`, `Attribute not found`, `Category id not found`, `Invalid parameters passed`, `Record(s) for identifier not found`, `Returned when query params are invalid`, `Returned when invalid data posted`, `Feed not found`, `Campaign ID not found`, `api-key not found`, `DMARC policy requires domain authentication`, `DNS records not properly configured`, `Invalid OTP code provided`, `OTP code has expired`, `Domain already exists in your account`, `The sum of all IP weights must equal 100`, `Authentication failed`, `Insufficient credits`, `Request already processed`
- `message` (string, required)

### 404 Not Found Error

- `code` (enum, required)
  - Allowed values: `invalid_parameter`, `missing_parameter`, `out_of_range`, `campaign_processing`, `campaign_sent`, `document_not_found`, `not_enough_credits`, `permission_denied`, `duplicate_parameter`, `duplicate_request`, `method_not_allowed`, `unauthorized`, `account_under_validation`, `not_acceptable`, `bad_request`, `unprocessable_entity`, `Domain does not exist`, `Contact email not found`, `Attribute not found`, `Category id not found`, `Invalid parameters passed`, `Record(s) for identifier not found`, `Returned when query params are invalid`, `Returned when invalid data posted`, `Feed not found`, `Campaign ID not found`, `api-key not found`, `DMARC policy requires domain authentication`, `DNS records not properly configured`, `Invalid OTP code provided`, `OTP code has expired`, `Domain already exists in your account`, `The sum of all IP weights must equal 100`, `Authentication failed`, `Insufficient credits`, `Request already processed`
- `message` (string, required)

## Examples

### batchId

```json
{
```

```python batchId
import requests
```

```javascript batchId
const url = 'https://api.brevo.com/v3/smtp/emailStatus/4320f270-a4e3-4a2e-b591-edfe30a5e627?endDate=2022-03-02&limit=100&offset=0&startDate=2022-02-02';
```

```go batchId
package main
```

```ruby batchId
require 'uri'
```

```java batchId
import com.mashape.unirest.http.HttpResponse;
```

```php batchId
<?php
```

```csharp batchId
using RestSharp;
```

```swift batchId
import Foundation
```

### messageId

```json
{
```

```python messageId
import requests
```

```javascript messageId
const url = 'https://api.brevo.com/v3/smtp/emailStatus/4320f270-a4e3-4a2e-b591-edfe30a5e627?endDate=2022-03-02&limit=100&offset=0&startDate=2022-02-02';
```

```go messageId
package main
```

```ruby messageId
require 'uri'
```

```java messageId
import com.mashape.unirest.http.HttpResponse;
```

```php messageId
<?php
```

```csharp messageId
using RestSharp;
```

```swift messageId
import Foundation
```