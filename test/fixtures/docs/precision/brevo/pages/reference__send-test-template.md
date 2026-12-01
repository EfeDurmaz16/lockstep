<!-- lockstep fixture
site: developers.brevo.com (Fern)
url: https://developers.brevo.com/reference/send-test-template.md
recorded: 2026-12-01
license: excerpt of Brevo's public API reference, copyright Brevo. Trimmed for Lockstep's docs-check precision test; not for redistribution.
trim: each code fence cut to its first line; headings, the request line and parameter bullets (descriptions cut) kept, other prose dropped
-->

# Send a template to your test list

POST https://api.brevo.com/v3/smtp/templates/{templateId}/sendTest

## Authentication

## Request

### Path parameters

- `templateId` (long, required)

### Body (application/json)

- `emailTo` (list of string, optional)

## Response

### 204

## Errors

### 400 Bad Request Error

- `code` (string, required)
- `message` (string, required)
- `blackListedEmails` (list of string, optional)
- `unexistingEmails` (list of string, optional)
- `withoutListEmails` (list of string, optional)

### 404 Not Found Error

- `message` (string, required)
- `code` (string, optional)

## Examples

```json
{}
```

```python
import requests
```

```javascript
const url = 'https://api.brevo.com/v3/smtp/templates/1/sendTest';
```

```go
package main
```

```ruby
require 'uri'
```

```java
import com.mashape.unirest.http.HttpResponse;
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