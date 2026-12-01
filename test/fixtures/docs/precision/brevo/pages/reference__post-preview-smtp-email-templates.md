<!-- lockstep fixture
site: developers.brevo.com (Fern)
url: https://developers.brevo.com/reference/post-preview-smtp-email-templates.md
recorded: 2026-12-01
license: excerpt of Brevo's public API reference, copyright Brevo. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Generate the rendered preview of transactional template

POST https://api.brevo.com/v3/smtp/template/preview

## Authentication

## Request

### Body (application/json)

## Response

### 200

- `fromEmail` (string, optional)
- `fromName` (string, optional)
- `html` (string, optional)
- `previewText` (string, optional)
- `subject` (string, optional)
- `usedFeedNames` (list of string, optional)

## Errors

### 400 Bad Request Error

- `code` (enum, required)
  - Allowed values: `invalid_parameter`, `missing_parameter`, `out_of_range`, `campaign_processing`, `campaign_sent`, `document_not_found`, `not_enough_credits`, `permission_denied`, `duplicate_parameter`, `duplicate_request`, `method_not_allowed`, `unauthorized`, `account_under_validation`, `not_acceptable`, `bad_request`, `unprocessable_entity`, `Domain does not exist`, `Contact email not found`, `Attribute not found`, `Category id not found`, `Invalid parameters passed`, `Record(s) for identifier not found`, `Returned when query params are invalid`, `Returned when invalid data posted`, `Feed not found`, `Campaign ID not found`, `api-key not found`, `DMARC policy requires domain authentication`, `DNS records not properly configured`, `Invalid OTP code provided`, `OTP code has expired`, `Domain already exists in your account`, `The sum of all IP weights must equal 100`, `Authentication failed`, `Insufficient credits`, `Request already processed`
- `message` (string, required)

## Examples

```json
null
```

```json
{
```

```python response
import requests
```

```javascript response
const url = 'https://api.brevo.com/v3/smtp/template/preview';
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