# MCP token budget

Always-loaded `tools/list` is `search` plus `execute`. Cap is 15. Tokens are chars/4.

| Spec | ops | tools | chars | tokens |
| --- | ---: | ---: | ---: | ---: |
| harbor | 12 | 2 | 1175 | 294 |
| fat-2000 | 2000 | 2 | 1004 | 251 |

The catalog stays in process. tools/list must not grow with operation count.
