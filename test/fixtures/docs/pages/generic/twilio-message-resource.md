<!-- lockstep fixture
site: twilio.com/docs (own platform, read by the generic adapter)
url: https://www.twilio.com/docs/messaging/api/message-resource.md
recorded: 2026-12-01
license: excerpt of Twilio's public documentation, copyright Twilio. Trimmed to at most 60 lines of vendor text for Lockstep's adapter tests; not for redistribution.
trim: markdown twin; frontmatter and prose dropped, headings and the first 11 of 127 fences kept, each fence body cut to its first 2 lines, lines over 160 characters cut
-->
# Messages resource
## Message Properties
## Message Status values
## NumSegments property
## Create a Message resource
`POST https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Messages.json`
### Path parameters
```json
[{"name":"AccountSid","in":"path","description":"The SID of the [Account](https://www.twilio.com/docs/iam/api/account) creating the Message resource.","schema":
```
### Request body parameters
```json
{"schema":{"type":"object","title":"CreateMessageRequest","required":["To"],"properties":{"To":{"type":"string","format":"phone-number","description":"The recip
```
## Twilio's request to the StatusCallback URL
### SMS/MMS
### WhatsApp and other messaging channels
## Send an SMS message
```js
// Download the helper library from https://www.twilio.com/docs/node/install
const twilio = require("twilio"); // Or, for ESM: import twilio from "twilio";
```
```python
# Download the helper library from https://www.twilio.com/docs/python/install
import os
```
```csharp
// Install the C# / .NET helper library from twilio.com/docs/csharp/install

```
```java
// Install the Java helper library from twilio.com/docs/java/install

```
```go
// Download the helper library from https://www.twilio.com/docs/go/install
package main
```
```php
<?php

```
```ruby
# Download the helper library from https://www.twilio.com/docs/ruby/install
require 'twilio-ruby'
```
```bash
# Install the twilio-cli from https://twil.io/cli

```
```bash
curl -X POST "https://api.twilio.com/2010-04-01/Accounts/$TWILIO_ACCOUNT_SID/Messages.json" \
--data-urlencode "From=+15557122661" \
```
