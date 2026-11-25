"""Webhook signature verification: Standard Webhooks, and a generic HMAC-SHA256 scheme.

Standard Webhooks: the signed content is `<webhook-id>.<webhook-timestamp>.<payload>`, HMAC-SHA256 with the
base64 secret (optionally prefixed `whsec_`), sent as space-separated `v1,<base64>` entries in
`webhook-signature`; any one match is enough. HMAC: the lower-case hex (or base64) HMAC-SHA256 of the signed
content template, keyed by the secret as UTF-8. Both check the timestamp before the signature, and compare
in constant time.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import time
from typing import Mapping, Optional, Union


class WebhookVerificationError(ValueError):
    """The delivery is not authentic. `reason` is signature, timestamp or missing-header."""

    def __init__(self, message: str, reason: str) -> None:
        super().__init__(message)
        self.reason: str = reason


def _header(headers: Mapping[str, str], name: str) -> Optional[str]:
    for key, value in headers.items():
        if str(key).lower() == name.lower():
            return str(value)
    return None


def _bytes(payload: Union[bytes, str]) -> bytes:
    return payload.encode() if isinstance(payload, str) else payload


def _check_time(stamp: str, tolerance_s: int, now: Optional[float]) -> int:
    try:
        timestamp = int(stamp)
    except ValueError as cause:
        raise WebhookVerificationError("the webhook timestamp is not an integer", "timestamp") from cause
    current = time.time() if now is None else now
    if abs(current - timestamp) > tolerance_s:
        raise WebhookVerificationError("the webhook timestamp is outside the tolerance", "timestamp")
    return timestamp


def _json(payload: Union[bytes, str]) -> object:
    try:
        return json.loads(_bytes(payload).decode())
    except (ValueError, UnicodeDecodeError) as cause:
        raise WebhookVerificationError("the webhook payload is not JSON", "signature") from cause


def _secret_bytes(secret: str) -> bytes:
    raw = secret[len("whsec_") :] if secret.startswith("whsec_") else secret
    try:
        return base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as cause:
        raise WebhookVerificationError("the webhook secret is not valid base64", "signature") from cause


def sign_webhook(*, payload: Union[bytes, str], webhook_id: str, timestamp: int, secret: str) -> str:
    """The `v1,<base64>` Standard Webhooks signature of one delivery. Used by tests and by senders."""
    content = f"{webhook_id}.{timestamp}.".encode() + _bytes(payload)
    return "v1," + base64.b64encode(hmac.new(_secret_bytes(secret), content, hashlib.sha256).digest()).decode()


def verify_webhook(*, payload: Union[bytes, str], headers: Mapping[str, str], secret: str, tolerance_s: int = 300, now: Optional[float] = None) -> object:
    """Check a Standard Webhooks delivery and return its decoded JSON body. Raises WebhookVerificationError."""
    webhook_id = _header(headers, "webhook-id")
    stamp = _header(headers, "webhook-timestamp")
    signatures = _header(headers, "webhook-signature")
    if not webhook_id or not stamp or not signatures:
        raise WebhookVerificationError("missing webhook-id, webhook-timestamp or webhook-signature header", "missing-header")
    timestamp = _check_time(stamp, tolerance_s, now)
    expected = sign_webhook(payload=payload, webhook_id=webhook_id, timestamp=timestamp, secret=secret).encode()
    if not any(hmac.compare_digest(candidate.encode(), expected) for candidate in signatures.split(" ") if candidate.startswith("v1,")):
        raise WebhookVerificationError("no webhook signature matched", "signature")
    return _json(payload)


def verify_hmac_webhook(
    *,
    payload: Union[bytes, str],
    headers: Mapping[str, str],
    secret: str,
    signature_header: str,
    timestamp_header: Optional[str] = None,
    signed_content: str = "{body}",
    encoding: str = "hex",
    tolerance_s: int = 300,
    now: Optional[float] = None,
) -> object:
    """Check an HMAC-SHA256 delivery. `signed_content` names `{timestamp}` and `{body}`."""
    signature = _header(headers, signature_header)
    stamp = _header(headers, timestamp_header) if timestamp_header else None
    if not signature or (timestamp_header and not stamp):
        raise WebhookVerificationError("missing webhook signature or timestamp header", "missing-header")
    if stamp is not None:
        _check_time(stamp, tolerance_s, now)
    head, has_body, tail = signed_content.partition("{body}")
    stamp_text = stamp or ""
    content = head.replace("{timestamp}", stamp_text).encode() + (_bytes(payload) if has_body else b"") + tail.replace("{timestamp}", stamp_text).encode()
    digest = hmac.new(secret.encode(), content, hashlib.sha256).digest()
    expected = digest.hex() if encoding == "hex" else base64.b64encode(digest).decode()
    if not hmac.compare_digest(signature.strip().lower().encode() if encoding == "hex" else signature.strip().encode(), expected.encode()):
        raise WebhookVerificationError("the webhook signature does not match", "signature")
    return _json(payload)
