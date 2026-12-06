<!-- lockstep fixture
site: resend.com/docs (Mintlify)
url: https://resend.com/docs/api-reference/emails/send-email.md
recorded: 2026-12-01
license: excerpt of Resend's public documentation, copyright Resend. Trimmed to at most 60 lines of vendor text for Lockstep's adapter tests; not for redistribution.
trim: markdown twin; headings, three parameter lines and every fence kept, each fence body cut to its first 2 lines, lines over 160 characters cut
-->
> ## Documentation Index
# Send Email
## Body Parameters
**from** `string` *required*
**to** `string | string[]` *required*
**subject** `string` *required*
```ts theme={"theme":{"light":"github-light","dark":"vesper"}}
variables: {
	CTA: 'Sign up now',
```
## Headers
```ts Node.js theme={"theme":{"light":"github-light","dark":"vesper"}}
import { Resend } from 'resend';

```
```php PHP theme={"theme":{"light":"github-light","dark":"vesper"}}
$resend = Resend::client('re_xxxxxxxxx');

```
```python Python theme={"theme":{"light":"github-light","dark":"vesper"}}
import resend

```
```rb Ruby theme={"theme":{"light":"github-light","dark":"vesper"}}
require "resend"

```
```go Go theme={"theme":{"light":"github-light","dark":"vesper"}}
package main

```
```rust Rust theme={"theme":{"light":"github-light","dark":"vesper"}}
use resend_rs::types::{CreateEmailBaseOptions};
use resend_rs::{Resend, Result};
```
```java Java theme={"theme":{"light":"github-light","dark":"vesper"}}
import com.resend.Resend;
import com.resend.core.exception.ResendException;
```
```csharp .NET theme={"theme":{"light":"github-light","dark":"vesper"}}
using Resend;

```
```bash cURL theme={"theme":{"light":"github-light","dark":"vesper"}}
curl -X POST 'https://api.resend.com/emails' \
     -H 'Authorization: Bearer re_xxxxxxxxx' \
```
```bash CLI theme={"theme":{"light":"github-light","dark":"vesper"}}
resend emails send \
  --from "Acme <onboarding@resend.dev>" \
```
```json Response theme={"theme":{"light":"github-light","dark":"vesper"}}
{
  "id": "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"
```
