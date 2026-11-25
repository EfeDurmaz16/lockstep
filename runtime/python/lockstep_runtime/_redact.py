"""Header, query, path and body redaction. Credentials never reach a record, a log line or an error."""

from __future__ import annotations

from typing import Mapping, Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from ._constants import CONSTANTS
from ._descriptor import AuthScheme
from ._guards import is_dict, is_sequence
from ._multipart import Upload

_ALWAYS_SENSITIVE_HEADERS = ("authorization", "cookie", "proxy-authorization", "set-cookie")


def sensitive_names(schemes: Mapping[str, AuthScheme]) -> tuple[frozenset[str], frozenset[str]]:
    """Header and query names to redact: the fixed credential headers plus every declared apiKey name.

    Every declared scheme is redacted, not only the fallback: a credential sent for any scheme
    must never survive into a record or a report.
    """
    headers: set[str] = set(_ALWAYS_SENSITIVE_HEADERS)
    query: set[str] = set()
    for scheme in schemes.values():
        if scheme.kind == "apiKey" and scheme.name:
            if scheme.location == "query":
                query.add(scheme.name.lower())
            else:
                headers.add(scheme.name.lower())
    return frozenset(headers), frozenset(query)


SENSITIVE_HEADER_NAMES, SENSITIVE_QUERY_NAMES = sensitive_names(CONSTANTS.auth_schemes)


def credential_like(name: object) -> bool:
    compact = str(name).lower().replace("-", "").replace("_", "")
    return compact == "password" or compact == "privatekey" or compact.endswith("secret") or compact.endswith("key") or "token" in compact or "credential" in compact or compact.endswith("signature")


def body_credential_like(name: object) -> bool:
    compact = str(name).lower().replace("-", "").replace("_", "")
    return credential_like(name) or compact == "password" or compact.endswith("secret") or compact == "privatekey"


def redact_headers(headers: Mapping[str, object]) -> dict[str, str]:
    return {
        str(key): "[REDACTED]" if str(key).lower() in SENSITIVE_HEADER_NAMES or credential_like(key) else str(value)
        for key, value in headers.items()
    }


def redact_url(url: str, path_template: str = "") -> str:
    parsed = urlsplit(url)
    path = parsed.path
    if path_template:
        actual = path.split("/")
        template = path_template.split("/")
        start = len(actual) - len(template)
        for index, segment in enumerate(template):
            if segment.startswith("{") and segment.endswith("}") and credential_like(segment[1:-1]):
                actual_index = start + index
                if actual_index >= 0:
                    actual[actual_index] = "%5BREDACTED%5D"
        path = "/".join(actual)
    query = [
        (key, "[REDACTED]" if key.lower() in SENSITIVE_QUERY_NAMES or credential_like(key) else value)
        for key, value in parse_qsl(parsed.query, keep_blank_values=True)
    ]
    return urlunsplit((parsed.scheme, parsed.netloc, path, urlencode(query, doseq=True), parsed.fragment))


def redact_body(value: object, seen: Optional[set[int]] = None) -> object:
    if isinstance(value, (Upload, bytes, bytearray, memoryview)):
        if isinstance(value, Upload):
            return {"data": "[BINARY]", "filename": value.filename, "content_type": value.content_type}
        return "[BINARY]"
    if not (is_dict(value) or is_sequence(value)):
        return value
    seen = set() if seen is None else seen
    marker = id(value)
    if marker in seen:
        return "[CIRCULAR]"
    seen.add(marker)
    if is_dict(value):
        return {
            key: "[REDACTED]" if body_credential_like(key) else redact_body(item, seen)
            for key, item in value.items()
        }
    return [redact_body(item, seen) for item in value]
