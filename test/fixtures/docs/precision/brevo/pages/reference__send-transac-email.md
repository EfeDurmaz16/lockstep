<!-- lockstep fixture
site: developers.brevo.com (Fern)
url: https://developers.brevo.com/reference/send-transac-email.md
recorded: 2026-12-01
license: excerpt of Brevo's public API reference, copyright Brevo. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Send a transactional email

POST https://api.brevo.com/v3/smtp/email

## Authentication

## Request

### Body (application/json)

- `attachment` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaAttachmentItems, optional)
- `batchId` (string, optional)
- `bcc` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaBccItems, optional)
- `cc` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaCcItems, optional)
- `headers` (map from string to any, optional)
- `htmlContent` (string, optional)
- `messageVersions` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItems, optional)
- `params` (map from string to any, optional)
- `replyTo` (SmtpEmailPostRequestBodyContentApplicationJsonSchemaReplyTo, optional)
- `scheduledAt` (datetime, optional)
- `sender` (SmtpEmailPostRequestBodyContentApplicationJsonSchemaSender, optional)
- `subject` (string, optional)
- `tags` (list of string, optional)
- `templateId` (long, optional)
- `textContent` (string, optional)
- `to` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaToItems, optional)

## Response

### 201

- `messageId` (string, optional)
- `messageIds` (list of string, optional)

### 202

## Errors

### 400 Bad Request Error

- `code` (enum, required)
  - Allowed values: `invalid_parameter`, `missing_parameter`, `out_of_range`, `campaign_processing`, `campaign_sent`, `document_not_found`, `not_enough_credits`, `permission_denied`, `duplicate_parameter`, `duplicate_request`, `method_not_allowed`, `unauthorized`, `account_under_validation`, `not_acceptable`, `bad_request`, `unprocessable_entity`, `Domain does not exist`, `Contact email not found`, `Attribute not found`, `Category id not found`, `Invalid parameters passed`, `Record(s) for identifier not found`, `Returned when query params are invalid`, `Returned when invalid data posted`, `Feed not found`, `Campaign ID not found`, `api-key not found`, `DMARC policy requires domain authentication`, `DNS records not properly configured`, `Invalid OTP code provided`, `OTP code has expired`, `Domain already exists in your account`, `The sum of all IP weights must equal 100`, `Authentication failed`, `Insufficient credits`, `Request already processed`
- `message` (string, required)

## Types

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaAttachmentItems

- `content` (string, optional)
- `name` (string, optional)
- `url` (string, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaBccItems

- `email` (string, required)
- `contactPixelTrackingConsent` (boolean, optional)
- `name` (string, optional)
- `removeTrackingPixel` (boolean, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaCcItems

- `email` (string, required)
- `contactPixelTrackingConsent` (boolean, optional)
- `name` (string, optional)
- `removeTrackingPixel` (boolean, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItems

- `to` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsToItems, required)
- `bcc` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsBccItems, optional)
- `cc` (list of SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsCcItems, optional)
- `htmlContent` (string, optional)
- `params` (map from string to any, optional)
- `replyTo` (SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsReplyTo, optional)
- `subject` (string, optional)
- `textContent` (string, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaReplyTo

- `email` (string, required)
- `name` (string, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaSender

- `email` (string, optional)
- `id` (long, optional)
- `name` (string, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaToItems

- `email` (string, required)
- `contactPixelTrackingConsent` (boolean, optional)
- `name` (string, optional)
- `removeTrackingPixel` (boolean, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsToItems

- `email` (string, required)
- `contactPixelTrackingConsent` (boolean, optional)
- `name` (string, optional)
- `removeTrackingPixel` (boolean, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsBccItems

- `email` (string, required)
- `contactPixelTrackingConsent` (boolean, optional)
- `name` (string, optional)
- `removeTrackingPixel` (boolean, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsCcItems

- `email` (string, required)
- `contactPixelTrackingConsent` (boolean, optional)
- `name` (string, optional)
- `removeTrackingPixel` (boolean, optional)

### SmtpEmailPostRequestBodyContentApplicationJsonSchemaMessageVersionsItemsReplyTo

- `email` (string, required)
- `name` (string, optional)

## Examples

### response

```json
{
```

```python response
import requests
```

```javascript response
const url = 'https://api.brevo.com/v3/smtp/email';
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

### response

```json
{
```

```python response
import requests
```

```javascript response
const url = 'https://api.brevo.com/v3/smtp/email';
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

### Static content example

```json
{
```

```json
{
```

```python Static content example
import requests
```

```javascript Static content example
const url = 'https://api.brevo.com/v3/smtp/email';
```

```go Static content example
package main
```

```ruby Static content example
require 'uri'
```

```java Static content example
import com.mashape.unirest.http.HttpResponse;
```

```php Static content example
<?php
```

```csharp Static content example
using RestSharp;
```

```swift Static content example
import Foundation
```

### Dynamic content example

```json
{
```

```json
{
```

```python Dynamic content example
import requests
```

```javascript Dynamic content example
const url = 'https://api.brevo.com/v3/smtp/email';
```

```go Dynamic content example
package main
```

```ruby Dynamic content example
require 'uri'
```

```java Dynamic content example
import com.mashape.unirest.http.HttpResponse;
```

```php Dynamic content example
<?php
```

```csharp Dynamic content example
using RestSharp;
```

```swift Dynamic content example
import Foundation
```