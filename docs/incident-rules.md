# Incident rules

Written 2026-08-21 for Kit gate K3. Source of truth for checks is `src/incident-rules.ts`. This file is the human list.

MI incidents is the share of `experiments/research/incidents.json` rows whose class is a code-generation defect and that are blocked by a passing rule. MI rules is pass count over the ten rules. Spec-vs-live, Go, Java, webhooks, Realtime sockets, and binary-format lies are out of the denominator. Harbor today: incidents 60/60 = 100, rules 10/10 = 100 after K4 slice 1 (nullable types and Retry-After).

Each rule has a checker. A poisoned snippet fails the checker. A generated Harbor kit is scored with the same functions.

## Rules

| Id | Statement | Incidents |
| --- | --- | --- |
| IR-01 | Retries are bounded and read Retry-After or a rate-limit header. | wd-065 |
| IR-02 | List helpers page from the server cursor, not last-id-as-after. The last id continues a walk only in the has_more fallback: no server cursor, `has_more: true`, an after-style parameter. | wd-050 wd-068 |
| IR-03 | Enums serialize as values, not names, tuples, or bitwise unions. | wd-010 wd-021 wd-033 wd-079 |
| IR-04 | Discriminated unions keep the tag. No first-match drop. | wd-024 wd-037 wd-060 wd-069 wd-073 wd-081 wd-085 |
| IR-05 | Explicit null stays. Omit stays omit. Empty arrays stay arrays. | wd-034 wd-077 wd-088 wd-089 |
| IR-06 | JSON parse keeps extras and primitives. No uuid/from_dict throws. | wd-027 wd-071 wd-074 wd-075 wd-084 wd-099 |
| IR-07 | JSON bodies are JSON. Paths and queries are strings. | wd-020 wd-022 wd-035 wd-036 wd-046 wd-054 wd-061 wd-072 wd-078 wd-080 wd-086 wd-096 |
| IR-08 | Types follow the IR. No `never` bodies. No erased IR objects. | wd-008 wd-032 wd-049 wd-055 wd-070 |
| IR-09 | One generation. TS, Python, CLI, and MCP expose the same IR operations. | wd-013 wd-015 wd-030 wd-038 wd-056 wd-057 wd-059 |
| IR-10 | Files load. No extra kwargs, late `__future__`, or `from_dict` on lists. | wd-005 wd-006 wd-007 wd-009 wd-029 wd-031 wd-052 wd-053 wd-076 wd-082 wd-083 wd-087 |

## How MI is counted

A codegen row is blocked when the rule it cites is pass on the generated kit. A fail on that rule means the incident is still open. Harbor today passes all ten rules. K4 still has TS-02, TS-05, TS-06, TS-10, and TS-14 open.
