# MCP token budget

Always-loaded code-mode `tools/list` is `search` plus `execute`, with no operation cap. Classic mode refuses more than 15 modeled operations. Tokens are chars/4.

| Spec | ops | tools | chars | tokens |
| --- | ---: | ---: | ---: | ---: |
| harbor | 12 | 2 | 1188 | 297 |
| fat-2000 | 2000 | 2 | 1004 | 251 |

The catalog stays in process. tools/list must not grow with operation count.
