import { describe, expect, it } from "vitest";
import { constantTimeEqual, fromHex, utf8 } from "../src/bytes.js";
import { hmacSha256, signatureHeader, verifySignature } from "../src/signature.js";

// GitHub's published test vector:
// https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
const GITHUB_SECRET = "It's a Secret to Everybody";
const GITHUB_PAYLOAD = "Hello, World!";
const GITHUB_SIGNATURE = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

describe("webhook signature", () => {
  it("reproduces GitHub's documented test vector", async () => {
    expect(await signatureHeader(GITHUB_SECRET, utf8(GITHUB_PAYLOAD))).toBe(GITHUB_SIGNATURE);
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), GITHUB_SIGNATURE)).toEqual({ ok: true });
  });

  it("rejects a signature with one flipped hex digit", async () => {
    const flipped = `${GITHUB_SIGNATURE.slice(0, -1)}6`;
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), flipped)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects the right signature over a body that differs by one byte", async () => {
    expect(await verifySignature([GITHUB_SECRET], utf8("Hello, World?"), GITHUB_SIGNATURE)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a signature made with another secret", async () => {
    const other = await signatureHeader("another secret entirely", utf8(GITHUB_PAYLOAD));
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), other)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a missing header", async () => {
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), null)).toEqual({ ok: false, reason: "missing_signature" });
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), "")).toEqual({ ok: false, reason: "missing_signature" });
  });

  it("rejects the legacy SHA-1 header format", async () => {
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), "sha1=01dc10d0c83e72ed246219cdd91669667fe2ca59")).toEqual({
      ok: false,
      reason: "malformed_signature",
    });
  });

  it("rejects truncated and non-hex signatures before comparing", async () => {
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), GITHUB_SIGNATURE.slice(0, -2))).toEqual({ ok: false, reason: "malformed_signature" });
    expect(await verifySignature([GITHUB_SECRET], utf8(GITHUB_PAYLOAD), `sha256=${"z".repeat(64)}`)).toEqual({ ok: false, reason: "malformed_signature" });
  });

  it("accepts the previous secret during rotation and refuses when no secret is configured", async () => {
    expect(await verifySignature(["the-new-secret-after-rotation", GITHUB_SECRET], utf8(GITHUB_PAYLOAD), GITHUB_SIGNATURE)).toEqual({ ok: true });
    expect(await verifySignature([], utf8(GITHUB_PAYLOAD), GITHUB_SIGNATURE)).toEqual({ ok: false, reason: "no_secret_configured" });
    expect(await verifySignature([""], utf8(GITHUB_PAYLOAD), GITHUB_SIGNATURE)).toEqual({ ok: false, reason: "no_secret_configured" });
  });

  it("computes the MAC over raw bytes, so non-ASCII payloads are signed as UTF-8", async () => {
    const body = utf8('{"title":"Ünïcode ✓"}');
    const header = await signatureHeader(GITHUB_SECRET, body);
    expect(await verifySignature([GITHUB_SECRET], body, header)).toEqual({ ok: true });
    expect((await hmacSha256(GITHUB_SECRET, body)).length).toBe(32);
  });
});

describe("constant time comparison", () => {
  it("is true only for identical bytes of equal length", () => {
    const a = fromHex("00ff10") as Uint8Array;
    expect(constantTimeEqual(a, Uint8Array.from([0x00, 0xff, 0x10]))).toBe(true);
    expect(constantTimeEqual(a, Uint8Array.from([0x00, 0xff, 0x11]))).toBe(false);
    expect(constantTimeEqual(a, Uint8Array.from([0x01, 0xff, 0x10]))).toBe(false);
    expect(constantTimeEqual(a, Uint8Array.from([0x00, 0xff]))).toBe(false);
  });

  it("parses hex strictly", () => {
    expect(fromHex("abc")).toBeNull();
    expect(fromHex("0g")).toBeNull();
    expect(fromHex("")).toEqual(new Uint8Array(0));
  });
});
