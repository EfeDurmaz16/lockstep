# cold-start/CS-10

Rule: the README's first example uses a real resource name and a plausible value.

Each side is the first example a new user meets in one SDK's README. For each side answer: does it call a real resource of its API by its real name, with values a user could plausibly send (an id of the right shape, an email that looks like an email, not foo, bar or string)? pass: real resource name and plausible values; partial: one of the two; fail: neither, or no example. Judge each side alone, never against the other. Do not guess who made a side.

Side a: the README's first example (ts). Side b: the README's first example (ts).

Answer in one JSON file (all bundles of a run in one answers array):

```json
{
  "schema": "bench.blind-result/v1",
  "panel": {
    "model": "<model id>",
    "judgedAt": "<ISO date>"
  },
  "answers": [
    {
      "bundle": "cold-start-cs-10-192e930e",
      "sha256": "<bundle sha256 from bundle.json>",
      "a": {
        "verdict": "pass | partial | fail",
        "note": "one line a reader can check"
      },
      "b": {
        "verdict": "pass | partial | fail",
        "note": "..."
      }
    }
  ]
}
```
