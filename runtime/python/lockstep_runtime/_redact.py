"""Redaction of headers, query strings, bodies and messages. Credentials never reach a log line, a record or an error.

The names come from runtime/contract.json (redact.headers and the two name patterns, matched against the
lower-cased name) plus every wire name the kit's own auth schemes use.
"""

from __future__ import annotations

import re
from typing import Iterable, Mapping, Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from ._descriptor import KitConstants, RuntimeContract
from ._guards import is_dict, is_sequence

REDACTED = "[REDACTED]"


class Redactor:
    """The redaction rules of one kit."""

    def __init__(self, contract: RuntimeContract, credential_headers: Iterable[str] = (), credential_query: Iterable[str] = ()) -> None:
        self._headers = frozenset(name.lower() for name in (*contract.redact_headers, *credential_headers))
        self._query_names = frozenset(name.lower() for name in credential_query)
        self._query = re.compile(contract.redact_query_pattern)
        self._body = re.compile(contract.redact_body_pattern)

    @classmethod
    def of(cls, constants: KitConstants) -> Redactor:
        headers = [scheme.name for scheme in constants.auth_schemes if scheme.kind == "header"]
        query = [scheme.name for scheme in constants.auth_schemes if scheme.kind == "query"]
        if constants.auth_fallback is not None and constants.auth_fallback.kind == "header":
            headers.append(constants.auth_fallback.name)
        return cls(constants.contract, headers, query)

    def header_is_secret(self, name: str) -> bool:
        return name.lower() in self._headers

    def query_is_secret(self, name: str) -> bool:
        lowered = name.lower()
        return lowered in self._query_names or self._query.search(lowered) is not None

    def headers(self, headers: Mapping[str, str]) -> dict[str, str]:
        return {str(key): REDACTED if self.header_is_secret(str(key)) else str(value) for key, value in headers.items()}

    def url(self, url: str) -> str:
        parts = urlsplit(url)
        if not parts.query:
            return url
        pairs = [(key, REDACTED if self.query_is_secret(key) else value) for key, value in parse_qsl(parts.query, keep_blank_values=True)]
        return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(pairs), parts.fragment))

    def body(self, value: object, depth: int = 0) -> object:
        if depth > 32:
            return "[TOO DEEP]"
        if is_dict(value):
            return {key: REDACTED if self._body.search(str(key).lower()) else self.body(item, depth + 1) for key, item in value.items()}
        if is_sequence(value):
            return [self.body(item, depth + 1) for item in value]
        return value


def scrub(text: str, secrets: Iterable[Optional[str]]) -> str:
    """The text with every secret the client sent replaced. Short values are left alone: they would erase words."""
    for secret in sorted({value for value in secrets if value and len(value) >= 4}, key=len, reverse=True):
        text = text.replace(secret, REDACTED)
    return text
