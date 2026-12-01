<!-- lockstep fixture
site: resend-wide
url: https://resend.com/docs/api-reference/segments/create-segment.md
recorded: 2026-12-01 (docs-check crawl, public page, no credentials)
license: excerpt of the vendor's public docs page, at most 60 lines of vendor text, kept as a test fixture only; the text stays Resend's. Code tabs docs-check does not judge (PHP, Ruby, Go, Rust, Java, .NET, CLI), prose and some Python tabs and response samples are cut.
-->
# Create Segment

## Body Parameters

```ts Node.js theme={"theme":{"light":"github-light","dark":"vesper"}}
import { Resend } from 'resend';

const resend = new Resend('re_xxxxxxxxx');

const { data, error } = await resend.segments.create({
  name: 'Registered Users',
});
```

```python Python theme={"theme":{"light":"github-light","dark":"vesper"}}
import resend

resend.api_key = 're_xxxxxxxxx'

params: resend.Segments.CreateParams = {
    "name": "Registered Users",
}

segment = resend.Segments.create(params)
```

```bash cURL theme={"theme":{"light":"github-light","dark":"vesper"}}
curl -X POST 'https://api.resend.com/segments' \
     -H 'Authorization: Bearer re_xxxxxxxxx' \
     -H 'Content-Type: application/json' \
     -d $'{
  "name": "Registered Users"
}'
```

```json Response theme={"theme":{"light":"github-light","dark":"vesper"}}
{
  "object": "segment",
  "id": "78261eea-8f8b-4381-83c6-79fa7120f1cf",
  "name": "Registered Users"
}
```

