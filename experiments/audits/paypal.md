# PayPal Orders v2

Date: 2026-08-20. Spec snapshot sha256 `14db0b9e0d7440e38595b823724599edc7ab8b7a2b41ac442463e81b7d477fd6`

## Inventory

| Item | Value |
| --- | --- |
| Operations | 9 |
| Schemas | 210 |
| Auth | bearer |
| Size | 971 KB |

## Lockstep run

Run 1: generate PASS, TypeScript FAIL, Python FAIL (`orders.create` is not an identifier).
Run 2: TypeScript PASS, Python PASS, Go PASS.

HTTP: not run. No sandbox credentials.

## Recommended next step

Good fixture for the kit. Do not claim PayPal is a customer.
