# Findings

Worst first.

## F01 Published TypeScript (@solana/pay-kit) disagrees on list fortune

Severity: high
Client: Published TypeScript (@solana/pay-kit)
Step: list fortune
Cause: published client did not execute: no adapter for fortune_list_1 (fortune.list)
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "no adapter for fortune_list_1 (fortune.list)"
```

## F02 Published Python (solana-pay-kit) disagrees on list fortune

Severity: high
Client: Published Python (solana-pay-kit)
Step: list fortune
Cause: published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "ModuleNotFoundError: No module named 'solana_pay_kit'"
```

## F03 Published TypeScript (@solana/pay-kit) disagrees on create summarize

Severity: high
Client: Published TypeScript (@solana/pay-kit)
Step: create summarize
Cause: published client did not execute: no adapter for summarize_create_4 (summarize.create)
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "no adapter for summarize_create_4 (summarize.create)"
```

## F04 Published Python (solana-pay-kit) disagrees on create summarize

Severity: high
Client: Published Python (solana-pay-kit)
Step: create summarize
Cause: published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "ModuleNotFoundError: No module named 'solana_pay_kit'"
```

## F07 Published TypeScript (@solana/pay-kit) disagrees on list joke

Severity: high
Client: Published TypeScript (@solana/pay-kit)
Step: list joke
Cause: published client did not execute: no adapter for joke_list_3 (joke.list)
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "no adapter for joke_list_3 (joke.list)"
```

## F08 Published Python (solana-pay-kit) disagrees on list joke

Severity: high
Client: Published Python (solana-pay-kit)
Step: list joke
Cause: published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "ModuleNotFoundError: No module named 'solana_pay_kit'"
```

## F09 Published TypeScript (@solana/pay-kit) disagrees on list stream

Severity: high
Client: Published TypeScript (@solana/pay-kit)
Step: list stream
Cause: published client did not execute: no adapter for stream_list_5 (stream.list)
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "no adapter for stream_list_5 (stream.list)"
```

## F10 Published Python (solana-pay-kit) disagrees on list stream

Severity: high
Client: Published Python (solana-pay-kit)
Step: list stream
Cause: published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
Impact: Breaks integrations or creates support tickets.

```
expected: {}
observed: "ModuleNotFoundError: No module named 'solana_pay_kit'"
```

## F05 Published TypeScript (@solana/pay-kit) disagrees on get quote

Severity: medium
Client: Published TypeScript (@solana/pay-kit)
Step: get quote
Cause: published client did not execute: no adapter for quote_get_2 (quote.get)
Impact: Confuses developers or wastes time matching fields.

```
expected: {"error":"not_found"}
observed: "no adapter for quote_get_2 (quote.get)"
```

## F06 Published Python (solana-pay-kit) disagrees on get quote

Severity: medium
Client: Published Python (solana-pay-kit)
Step: get quote
Cause: published client did not execute: ModuleNotFoundError: No module named 'solana_pay_kit'
Impact: Confuses developers or wastes time matching fields.

```
expected: {"error":"not_found"}
observed: "ModuleNotFoundError: No module named 'solana_pay_kit'"
```
