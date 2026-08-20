# wd-041 usage typed non-null, wire is null

Incident: https://github.com/openai/openai-node/issues/1402

Live `usage` was sometimes null. Generated TypeScript did not allow null. Runtime JSON still parsed, so body compare stayed quiet.

Types-only compare flags `null_forbidden` when the published field is a non-null object and the GET body is null.

Repro: `test/types-only.test.ts`. Fixture: `test/fixtures/types-only/lies.d.ts`.

This is the class of lie, not a live OpenAI token run.
