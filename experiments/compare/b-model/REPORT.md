# B-model subset (declared)

Date 2026-08-22.

Declared before a run, as STEERING required:

| Item | Frozen choice |
| --- | --- |
| Spec | K10 Stripe slice (16 operations). Already frozen in the kit campaign. |
| Sides | Lockstep kit vs `stripe@22.5.0` |
| Tasks | Same `deriveCompareTasks` list as B-walker |
| Agent | One real model, blind to family |
| Signal | Wrong method-name guesses before first success |

This is the usability cell. The walker row stays B-walker / discoverability.

## Run

Not executed. No model API key is in this environment (`OPENAI_API_KEY` and `ANTHROPIC_API_KEY` unset). Inventing a model score would be the walker again.

The subset stays declared. One honest model cell still beats eighteen walker cells. The next run uses this table and does not pick a different spec after seeing a score.
