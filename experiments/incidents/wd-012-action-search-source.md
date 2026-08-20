# wd-012 ActionSearchSource type incomplete

Incident: https://github.com/openai/openai-python/issues/2736

Published types said `type: Literal["url"]` and `url: str`. Live weather/sports/finance sources returned `type='api'`, `url=None`.

`lockstep types` compares the published `.d.ts` / `.pyi` to a GET body. It does not execute the client. A live `type=api` is a `literal_miss`. A live `url=null` is `null_forbidden`.

Repro: `test/types-only.test.ts`. Fixture: `test/fixtures/types-only/lies.d.ts`.

This is the class of lie, not a live OpenAI token run.
