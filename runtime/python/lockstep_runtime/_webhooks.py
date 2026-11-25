"""Webhook signature verification for the Standard Webhooks scheme.

Signed content is `<webhook-id>.<webhook-timestamp>.<payload>`, signed with HMAC-SHA256 and
sent base64-encoded as `v1,<signature>` entries in `webhook-signature`, separated by spaces.
The secret is base64, optionally prefixed with `whsec_`. Comparison is constant time.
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
    """The delivery is not authentic, is malformed, or is outside the timestamp tolerance."""


def _secret_bytes(secret: str) -> bytes:
    raw = secret[len("whsec_"):] if secret.startswith("whsec_") else secret
    try:
        return base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as cause:
        raise WebhookVerificationError("webhook secret is not valid base64") from cause


def _header(headers: Mapping[str, str], name: str) -> Optional[str]:
    lowered = {str(key).lower(): str(value) for key, value in headers.items()}
    return lowered.get(name)


def sign_webhook(*, payload: Union[bytes, str], webhook_id: str, timestamp: int, secret: str) -> str:
    """The `v1,<base64>` signature of one delivery. Used by tests and by senders."""
    body = payload.encode() if isinstance(payload, str) else payload
    content = f"{webhook_id}.{timestamp}.".encode() + body
    digest = hmac.new(_secret_bytes(secret), content, hashlib.sha256).digest()
    return "v1," + base64.b64encode(digest).decode()


def verify_webhook(*, payload: Union[bytes, str], headers: Mapping[str, str], secret: str, tolerance_s: int = 300, now: Optional[float] = None) -> object:
    """Check a delivery and return its decoded JSON body. Raises WebhookVerificationError."""
    webhook_id = _header(headers, "webhook-id")
    stamp = _header(headers, "webhook-timestamp")
    signatures = _header(headers, "webhook-signature")
    if not webhook_id or not stamp or not signatures:
        raise WebhookVerificationError("missing webhook-id, webhook-timestamp or webhook-signature header")
    try:
        timestamp = int(stamp)
    except ValueError as cause:
        raise WebhookVerificationError("webhook-timestamp is not an integer") from cause
    current = time.time() if now is None else now
    if abs(current - timestamp) > tolerance_s:
        raise WebhookVerificationError("webhook-timestamp is outside the tolerance")
    expected = sign_webhook(payload=payload, webhook_id=webhook_id, timestamp=timestamp, secret=secret)
    for candidate in signatures.split(" "):
        if candidate.startswith("v1,") and hmac.compare_digest(candidate.encode(), expected.encode()):
            body = payload.decode() if isinstance(payload, bytes) else payload
            try:
                return json.loads(body)
            except ValueError as cause:
                raise WebhookVerificationError("webhook payload is not JSON") from cause
    raise WebhookVerificationError("no webhook signature matched")
