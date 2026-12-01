<!-- lockstep fixture
site: resend-wide
url: https://resend.com/docs/api-reference/topics/create-topic.md
recorded: 2026-12-01 (docs-check crawl, public page, no credentials)
license: excerpt of the vendor's public docs page, about 60 lines of vendor text at most, kept as a test fixture only; the text stays Resend's. Prose and most code tabs are cut; a PHP or CLI tab is kept where the test needs a tab that binds to nothing.
-->
# Create Topic

## Body Parameters

```ts Node.js theme={"theme":{"light":"github-light","dark":"vesper"}}
import { Resend } from 'resend';

const resend = new Resend('re_xxxxxxxxx');

const { data, error } = await resend.topics.create({
  name: 'Weekly Newsletter',
  defaultSubscription: 'opt_in',
});
```

```python Python theme={"theme":{"light":"github-light","dark":"vesper"}}
import resend

resend.api_key = "re_xxxxxxxxx"

resend.Topics.create({
    "name": "Weekly Newsletter",
    "default_subscription": "opt_in",
    "description": "Subscribe to our weekly newsletter for updates",
})
```

```bash cURL theme={"theme":{"light":"github-light","dark":"vesper"}}
curl -X POST 'https://api.resend.com/topics' \
     -H 'Authorization: Bearer re_xxxxxxxxx' \
     -H 'Content-Type: application/json' \
     -d $'{
  "name": "Weekly Newsletter",
  "default_subscription": "opt_in"
}'
```

```json Response theme={"theme":{"light":"github-light","dark":"vesper"}}
{
  "object": "topic",
  "id": "b6d24b8e-af0b-4c3c-be0c-359bbd97381e"
}
```

