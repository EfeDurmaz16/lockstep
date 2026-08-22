# Polish instrument

This is a new instrument. It is not the closed blind aesthetic panel.

The old panel asked which of two anonymized clients a reviewer would ship. It needed an opponent, a preference, and a ship vote. That panel is closed. Do not re-run it. Do not rebuild it under another name.

This instrument asks a different question about one artifact:

> Read this excerpt alone. For each frozen family below, say whether a first-time caller can answer it from the excerpt. Count the families that stay unanswered. Lower is better.

No opponent. No comparison. No ship vote. Absolute scale.

## Frozen families

Score one point for each family the excerpt does not answer. Range is 0 to 7.

| Id | Family |
| --- | --- |
| Q1 | How do I construct the client and authenticate? |
| Q2 | Which method do I call for the job named in the excerpt? |
| Q3 | What must I pass, what is optional, and what does each argument mean beyond its name? |
| Q4 | What concrete fields come back, and what do they mean? |
| Q5 | What errors can this call raise, and how do I tell them apart? |
| Q6 | Is there a runnable example I can copy? |
| Q7 | What side effect or state change does a write cause? |

A family is answered only when the excerpt states it. A method name is not enough for Q3, Q4, Q5, or Q7. A generic `@returns The operation response.` does not answer Q4.

## Excerpt recipe

One artifact, three slices from the same generated `sdk.ts`:

1. Client constructor options, first 12 lines of the class constructor or options type
2. The first IR resource surface, first 40 lines including doc comments
3. `ApiError` (or the generated error class), first 15 lines

Do not include a second SDK. Do not include a vendor file in the same packet as our excerpt.

## Calibration

One vendor artifact may be scored with the same families so the scale has an external anchor. Report the count and the file path. Do not copy vendor comments, doc prose, or source into this spec, into a model prompt, or into emitted kit text.

## What this number is not

It is not MB, MBF, or a ship vote. It does not say our client looks better or worse than a vendor client. It says how many of seven caller questions one excerpt leaves open.
