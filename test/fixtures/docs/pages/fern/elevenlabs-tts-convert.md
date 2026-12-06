<!-- lockstep fixture
site: elevenlabs.io/docs (Fern)
url: https://elevenlabs.io/docs/api-reference/text-to-speech/convert.md
recorded: 2026-12-01
license: excerpt of ElevenLabs's public documentation, copyright ElevenLabs. Trimmed to at most 60 lines of vendor text for Lockstep's adapter tests; not for redistribution.
trim: markdown twin; headings, the endpoint line, four parameter lines (descriptions dropped) and every fence kept, each fence body cut to its first 2 lines, lines over 160 characters cut
-->
# Create speech
POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}
## Servers
## Request
### Path parameters
- `voice_id` (string, required)
### Query parameters
- `output_format` (enum, optional, default: mp3_44100_128)
### Body (application/json)
- `text` (string, required)
- `model_id` (string, optional, default: eleven_multilingual_v2)
## Response
### 200
## Errors
### 422 Unprocessable Entity Error
## Types
### VoiceSettingsResponseModel
### PronunciationDictionaryVersionLocatorRequestModel
### EffectsSpec-Input
### ValidationError
### ValidationErrorLocItems
## Examples
```json
{
  "text": "The first move is what sets everything in motion.",
```
```python
import requests

```
```javascript
const url = 'https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128';
const options = {
```
```go
package main

```
```ruby
require 'uri'
require 'net/http'
```
```java
import com.mashape.unirest.http.HttpResponse;
import com.mashape.unirest.http.Unirest;
```
```php
<?php
require_once('vendor/autoload.php');
```
```csharp
using RestSharp;

```
```swift
import Foundation

```
