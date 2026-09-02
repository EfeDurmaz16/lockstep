# MCP token budget

Always-loaded code-mode `tools/list` is `search` plus `execute`; search returns at most 15 catalog rows per call. Classic mode refuses more than 15 modeled operations. Tokens are chars/4.

| Spec | ops | tools | chars | tokens |
| --- | ---: | ---: | ---: | ---: |
| harbor | 12 | 2 | 1224 | 306 |
| fat-2000 | 2000 | 2 | 1040 | 260 |

The catalog stays in process. tools/list must not grow with operation count.
