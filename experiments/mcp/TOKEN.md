# MCP token budget

Always-loaded `tools/list` is `search` plus `execute`. Cap is 15. Tokens are chars/4.

| Spec | ops | tools | chars | tokens |
| --- | ---: | ---: | ---: | ---: |
| harbor | 12 | 2 | 1105 | 277 |
| fat-2000 | 2000 | 2 | 1099 | 275 |

The catalog stays in process. tools/list must not grow with operation count.
