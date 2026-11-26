"""Webhook signature verification: Standard Webhooks, and the HMAC schemes a kit declares.

Standard Webhooks: the signed content is `<webhook-id>.<webhook-timestamp>.<payload>`, HMAC-SHA256 with the
base64 secret (optionally prefixed `whsec_`), sent as space-separated `v1,<base64>` entries in
`webhook-signature`; any one match is enough. HMAC: what a kit's lockstep.yaml declares under
webhooks.signature, the lower-case hex (or base64) HMAC-SHA256 or HMAC-SHA512 of the signed content template,
keyed by the secret as UTF-8, after a literal prefix such as `v1=`. Both check the timestamp before the
signature, compare in constant time, and raise on every failure: no return value means "unverified".
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import time
from typing import Any, Callable, Dict, Iterable, Optional, Protocol, Tuple, Union, cast


class WebhookVerificationError(ValueError):
    """The delivery is not authentic. `reason` is signature, timestamp or missing-header."""

    def __init__(self, message: str, reason: str) -> None:
        super().__init__(message)
        self.reason: str = reason


class HeaderItems(Protocol):
    """Anything with items(): a dict, or http.client.HTTPMessage, whose items() repeats a name sent twice."""

    def items(self) -> Iterable[Tuple[Any, Any]]: ...


_DIGESTS: Dict[str, Callable[..., Any]] = {"hmac-sha256": hashlib.sha256, "hmac-sha512": hashlib.sha512}


def _header(headers: HeaderItems, name: str) -> Optional[str]:
    """One header, case-insensitive. A header sent twice lets a sender pick which copy is read: refused."""
    seen: Optional[str] = None
    for key, value in headers.items():
        if str(key).lower() != name.lower():
            continue
        if seen is not None or not isinstance(value, str):
            raise WebhookVerificationError(f"the delivery repeats {name}", "missing-header")
        seen = value
    return seen


def _bytes(payload: Union[bytes, bytearray, str]) -> bytes:
    return payload.encode() if isinstance(payload, str) else bytes(payload)


def _check_time(stamp: str, tolerance_s: int, now: Optional[float]) -> int:
    if not (stamp.isascii() and stamp.isdigit()):
        raise WebhookVerificationError("the webhook timestamp is not a whole number of seconds", "timestamp")
    timestamp = int(stamp)
    current = time.time() if now is None else now
    if abs(current - timestamp) > tolerance_s:
        raise WebhookVerificationError("the webhook timestamp is outside the tolerance", "timestamp")
    return timestamp


def _json(payload: Union[bytes, bytearray, str]) -> object:
    try:
        return cast(object, json.loads(_bytes(payload).decode()))
    except (ValueError, UnicodeDecodeError) as cause:
        raise WebhookVerificationError("the webhook payload is not JSON", "signature") from cause


def _secret_bytes(secret: str) -> bytes:
    raw = secret[len("whsec_") :] if secret.startswith("whsec_") else secret
    try:
        return base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as cause:
        raise WebhookVerificationError("the webhook secret is not valid base64", "signature") from cause


def sign_webhook(*, payload: Union[bytes, bytearray, str], webhook_id: str, timestamp: int, secret: str) -> str:
    """The `v1,<base64>` Standard Webhooks signature of one delivery. Used by tests and by senders."""
    content = f"{webhook_id}.{timestamp}.".encode() + _bytes(payload)
    return "v1," + base64.b64encode(hmac.new(_secret_bytes(secret), content, hashlib.sha256).digest()).decode()


def verify_webhook(*, payload: Union[bytes, bytearray, str], headers: HeaderItems, secret: str, tolerance_s: int = 300, now: Optional[float] = None) -> object:
    """Check a Standard Webhooks delivery and return its decoded JSON body. Raises WebhookVerificationError."""
    if not secret:
        raise WebhookVerificationError("no webhook secret was given", "signature")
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
    payload: Union[bytes, bytearray, str],
    headers: HeaderItems,
    secret: str,
    signature_header: str,
    timestamp_header: Optional[str] = None,
    signed_content: str = "{body}",
    encoding: str = "hex",
    algorithm: str = "hmac-sha256",
    prefix: str = "",
    tolerance_s: int = 300,
    now: Optional[float] = None,
) -> object:
    """Check an HMAC delivery (`algorithm` hmac-sha256 or hmac-sha512). `signed_content` names `{timestamp}` and `{body}`."""
    digest_of = _DIGESTS.get(algorithm)
    if digest_of is None:
        raise WebhookVerificationError("the webhook algorithm is not one this runtime verifies", "signature")
    if not secret:
        raise WebhookVerificationError("no webhook secret was given", "signature")
    signature = _header(headers, signature_header)
    stamp = _header(headers, timestamp_header) if timestamp_header else None
    if not signature or (timestamp_header and not stamp):
        raise WebhookVerificationError("missing webhook signature or timestamp header", "missing-header")
    if stamp is not None:
        _check_time(stamp, tolerance_s, now)
    stamp_text = (stamp or "").encode()
    body = _bytes(payload)
    content = body.join(part.encode().replace(b"{timestamp}", stamp_text) for part in signed_content.split("{body}"))
    digest = hmac.new(secret.encode(), content, digest_of).digest()
    expected = digest.hex() if encoding == "hex" else base64.b64encode(digest).decode()
    given = signature.strip()
    # A value without the declared prefix names another scheme: refused, never compared.
    if not given.startswith(prefix):
        raise WebhookVerificationError("the webhook signature does not carry the declared prefix", "signature")
    given = given[len(prefix) :]
    if not hmac.compare_digest(given.lower().encode() if encoding == "hex" else given.encode(), expected.encode()):
        raise WebhookVerificationError("the webhook signature does not match", "signature")
    return _json(payload)
