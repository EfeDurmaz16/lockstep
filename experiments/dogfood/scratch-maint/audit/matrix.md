# Conformance matrix

| Scenario | HTTP | Result | Failures |
| --- | --- | --- | --- |
| list-fortune | ok | FAIL | published client did not execute: no adapter for fortune_list_1 (fortune.list); published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit' |
| create-summarize | ok | FAIL | published client did not execute: no adapter for summarize_create_4 (summarize.create); published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit' |
| get-quote | fail | FAIL | published client did not execute: no adapter for quote_get_2 (quote.get); published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit' |
| list-joke | ok | FAIL | published client did not execute: no adapter for joke_list_3 (joke.list); published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit' |
| list-stream | ok | FAIL | published client did not execute: no adapter for stream_list_5 (stream.list); published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit' |
