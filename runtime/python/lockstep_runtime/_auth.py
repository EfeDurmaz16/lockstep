"""Credentials: the caller's types, resolution against declared schemes, and placement on the wire."""

from __future__ import annotations

import base64
from typing import Awaitable, Callable, Mapping, NamedTuple, Optional, Sequence, Union
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from ._descriptor import AuthScheme
from ._guards import is_dict, is_list, is_mapping


class BearerAuth(NamedTuple):
    """Bearer credential supplied to a declared authentication scheme."""

    token: str
    kind: str = "bearer"


class ApiKeyAuth(NamedTuple):
    """API key credential supplied to a declared authentication scheme."""

    value: str
    kind: str = "apiKey"


class BasicAuth(NamedTuple):
    """Basic authentication credential."""

    username: str
    password: str = ""
    kind: str = "basic"


AuthCredential = Union[BearerAuth, ApiKeyAuth, BasicAuth]
AuthProvider = Union[AuthCredential, Callable[[], AuthCredential]]
AsyncAuthProvider = Union[AuthCredential, Callable[[], Union[AuthCredential, Awaitable[AuthCredential]]]]
AuthConfig = Union[AuthProvider, Mapping[str, AuthProvider]]
AsyncAuthConfig = Union[AsyncAuthProvider, Mapping[str, AsyncAuthProvider]]

# One operation's security requirement as generated code passes it: an OR of alternatives,
# each an AND of scheme names, `[{"schemes": [{"name": "bearer"}]}]`. An empty alternative is anonymous.
AuthRequirements = Sequence[Mapping[str, object]]


def is_credential(value: object) -> bool:
    if isinstance(value, (BearerAuth, ApiKeyAuth, BasicAuth)):
        return True
    return is_dict(value) and value.get("kind") in ("bearer", "apiKey", "basic")


def credential_kind(value: object) -> object:
    return value.get("kind") if is_dict(value) else getattr(value, "kind", None)


def credential_value(value: object, name: str, default: object = None) -> object:
    return value.get(name, default) if is_dict(value) else getattr(value, name, default)


def fallback_credential(token: Optional[str], scheme: AuthScheme) -> Optional[AuthCredential]:
    """The client's single token (option or environment) as a credential of the scheme's kind."""
    if not token:
        return None
    if scheme.kind == "basic":
        username, separator, password = token.partition(":")
        return BasicAuth(username, password if separator else "")
    if scheme.kind == "apiKey":
        return ApiKeyAuth(token)
    return BearerAuth(token)


def provider_for(configured: object, scheme_name: str, alternative_size: int) -> object:
    if is_mapping(configured) and not is_credential(configured):
        return configured.get(scheme_name)
    return configured if alternative_size == 1 else None


def required_scheme_names(alternative: Mapping[str, object]) -> list[str]:
    """The scheme names of one alternative, in order."""
    schemes = alternative.get("schemes")
    names: list[str] = []
    if is_list(schemes):
        for required in schemes:
            name = required.get("name") if is_dict(required) else None
            names.append(name if isinstance(name, str) else "")
    return names


def has_explicit_auth(url: str, headers: Mapping[str, str], scheme: AuthScheme) -> bool:
    lowered = {str(key).lower(): str(value) for key, value in headers.items()}
    if scheme.kind in ("bearer", "basic"):
        return "authorization" in lowered
    if scheme.kind != "apiKey" or not scheme.name:
        return False
    wire_name = scheme.name
    if scheme.location == "query":
        return any(key == wire_name for key, _value in parse_qsl(urlsplit(url).query, keep_blank_values=True))
    if scheme.location == "cookie":
        return any(part.strip().startswith(wire_name + "=") for part in lowered.get("cookie", "").split(";") if part.strip())
    return wire_name.lower() in lowered


def apply_credentials(url: str, headers: dict[str, str], resolved: list[tuple[AuthScheme, object]]) -> tuple[str, dict[str, str]]:
    parsed = urlsplit(url)
    query = list(parse_qsl(parsed.query, keep_blank_values=True))
    query_names = {key for key, _ in query}
    for scheme, credential in resolved:
        if scheme.kind == "bearer" and "authorization" not in {key.lower() for key in headers}:
            raw = str(credential_value(credential, "token", ""))
            headers["authorization"] = raw if " " in raw else "Bearer " + raw
        elif scheme.kind == "basic" and "authorization" not in {key.lower() for key in headers}:
            raw = str(credential_value(credential, "username", "")) + ":" + str(credential_value(credential, "password", ""))
            headers["authorization"] = "Basic " + base64.b64encode(raw.encode()).decode()
        elif scheme.kind == "apiKey":
            wire_name = scheme.name
            value = str(credential_value(credential, "value", ""))
            if scheme.location == "query" and wire_name and wire_name not in query_names:
                query.append((wire_name, value))
                query_names.add(wire_name)
            elif scheme.location == "cookie" and wire_name:
                current = headers.get("cookie", "")
                present = any(part.strip().startswith(wire_name + "=") for part in current.split(";") if part.strip())
                if not present:
                    headers["cookie"] = "; ".join(part for part in (current, wire_name + "=" + value) if part)
            elif wire_name and wire_name.lower() not in {key.lower() for key in headers}:
                headers[wire_name.lower()] = value
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(query, doseq=True), parsed.fragment)), headers


def query_credential_names(schemes: Mapping[str, AuthScheme]) -> set[str]:
    """Wire names of apiKey schemes placed in the query: kept across same-origin redirects."""
    return {scheme.name for scheme in schemes.values() if scheme.kind == "apiKey" and scheme.location == "query" and scheme.name}


def missing_credential_message(credential_env: str) -> str:
    return "authentication required; pass token= or auth= to the client, or set the " + credential_env + " environment variable"
