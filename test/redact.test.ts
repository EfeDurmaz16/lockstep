import { describe, expect, it } from "vitest";
import { REDACTED, redactString, redactValue } from "../src/redact.js";

describe("redact", () => {
  it("redacts bearer headers, token keys, and known secret values", () => {
    expect(redactString("Bearer harbor_test_key")).toBe(REDACTED);
    expect(redactString("Authorization: Bearer polar_oat_exampletokenvalue")).toBe(
      `Authorization: ${REDACTED}`,
    );
    expect(redactValue({ authorization: "Bearer abc", email: "ada@example.com" })).toEqual({
      authorization: REDACTED,
      email: "ada@example.com",
    });
    expect(redactValue({ token: "secret-value", ok: true })).toEqual({ token: REDACTED, ok: true });
    expect(redactValue({
      response_api_key: "response-key",
      nested: { signingCredential: "credential-value", webhook_signature: "signature-value" },
    })).toEqual({
      response_api_key: REDACTED,
      nested: { signingCredential: REDACTED, webhook_signature: REDACTED },
    });
    expect(redactString("left secret-value right", ["secret-value"])).toBe(`left ${REDACTED} right`);
  });

  it("redacts custom key names recursively without changing unrelated values", () => {
    expect(
      redactValue(
        {
          Email: "ada@example.com",
          billing: {
            AMOUNT: 4200,
            currency: "usd",
          },
          accounts: [{ Account_Id: "acct_123", active: true }],
        },
        [],
        ["email", "amount", "account_id"],
      ),
    ).toEqual({
      Email: REDACTED,
      billing: {
        AMOUNT: REDACTED,
        currency: "usd",
      },
      accounts: [{ Account_Id: REDACTED, active: true }],
    });
  });

  it("redacts signature and id-token key families whatever the vendor calls them", () => {
    expect(
      redactValue({
        signature: "3a7f0c11d9",
        "x-signature": "3a7f0c11d9",
        "x-hub-signature-256": "sha256=3a7f0c11d9",
        "stripe-signature": "t=1,v1=3a7f0c11d9",
        id_token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
        session_token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
        jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
        signatory: "ada",
      }),
    ).toEqual({
      signature: REDACTED,
      "x-signature": REDACTED,
      "x-hub-signature-256": REDACTED,
      "stripe-signature": REDACTED,
      id_token: REDACTED,
      session_token: REDACTED,
      jwt: REDACTED,
      signatory: "ada",
    });
  });

  it("keeps literal extra redaction separate from custom key redaction", () => {
    expect(
      redactValue(
        {
          note: "account secret-value",
          custom_secret: "redact by key",
          untouched: "safe",
        },
        ["secret-value"],
        ["CUSTOM_SECRET"],
      ),
    ).toEqual({
      note: `account ${REDACTED}`,
      custom_secret: REDACTED,
      untouched: "safe",
    });
  });
});
