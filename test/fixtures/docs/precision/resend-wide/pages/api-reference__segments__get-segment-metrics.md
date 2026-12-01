<!-- lockstep fixture
site: resend-wide
url: https://resend.com/docs/api-reference/segments/get-segment-metrics.md
recorded: 2026-12-01 (docs-check crawl, public page, no credentials)
license: excerpt of the vendor's public docs page, about 60 lines of vendor text at most, kept as a test fixture only; the text stays Resend's. Prose and most code tabs are cut; a PHP or CLI tab is kept where the test needs a tab that binds to nothing.
-->
# Retrieve Metrics

## Query Parameters

## Metrics

```ts Node.js theme={"theme":{"light":"github-light","dark":"vesper"}}
import { Resend } from 'resend';

const resend = new Resend('re_xxxxxxxxx');

const { data, error } = await resend.segments.metrics({
  dimensions: ['segment'],
  metrics: ['all_contacts'],
});
```

```bash cURL theme={"theme":{"light":"github-light","dark":"vesper"}}
curl -X GET 'https://api.resend.com/segments/metrics?dimensions=segment&metrics=all_contacts' \
     -H 'Authorization: Bearer re_xxxxxxxxx'
```

```json Response theme={"theme":{"light":"github-light","dark":"vesper"}}
{
  "object": "metrics",
  "metrics": ["all_contacts"],
  "dimensions": ["segment"],
  "totals": {
    "all_contacts": 12450
  },
  "data": [
    {
      "id": "78261eea-8f8b-4381-83c6-79fa7120f1cf",
      "name": "Registered Users",
      "all_contacts": 4300
    }
  ]
}
```

