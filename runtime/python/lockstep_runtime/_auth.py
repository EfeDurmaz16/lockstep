"""Credentials (design 5.3): resolution from client options and the environment, choice of an alternative, placement.

Each declared scheme takes the keyword named after its id in snake case (`header_key` for `headerKey`).
A scheme that reads the kit's main credential variable also takes `api_key`. Basic auth takes `username`
and `password`. OAuth client credentials take `client_id` and `client_secret`. Every one of them falls
back to its environment variable. A value may be a string or a function returning one (called per attempt).
"""

from __future__ import annotations

import base64
import re
from dataclasses import dataclass
from typing import Callable, List, Mapping, Optional, Sequence, Tuple, Union

from ._descriptor import AuthScheme, KitConstants, OperationDescriptor
from ._errors import MissingCredentialError

# A credential as the caller passes it: the value, or a function returning it (sync, or awaitable in the async client).
CredentialSource = Union[str, Callable[[], object]]


def option_name(scheme_id: str) -> str:
    """The client keyword of a scheme id: snake case, lower case."""
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", scheme_id)
    return re.sub(r"[^0-9a-zA-Z]+", "_", spaced).strip("_").lower()


@dataclass(frozen=True)
class BasicPair:
    username: CredentialSource
    password: CredentialSource


@dataclass(frozen=True)
class Placement:
    """Where one credential goes. kind: bearer, basic, header, query or cookie."""

    kind: str
    name: str
    source: Union[CredentialSource, BasicPair, None]
    """None means the OAuth token source supplies the value."""


class Credentials:
    """The credentials of one client, resolved once at construction from options and the environment."""

    def __init__(self, constants: KitConstants, options: Mapping[str, object], env: Mapping[str, str]) -> None:
        self._constants = constants
        self._values: dict[str, Union[CredentialSource, BasicPair]] = {}
        for scheme in constants.auth_schemes:
            if scheme.kind == "basic":
                basic = _basic(options, env, scheme, scheme.env == constants.credential_env)
                if basic is not None:
                    self._values[scheme.id] = basic
                continue
            value = _source(options.get(option_name(scheme.id)))
            if value is None and scheme.env == constants.credential_env:
                value = _source(options.get("api_key"))
            if value is None and scheme.id in constants.extra_credential_env:
                value = _env(env, constants.extra_credential_env[scheme.id])
            if value is None:
                value = _env(env, scheme.env)
            if value is not None:
                self._values[scheme.id] = value
        fallback = constants.auth_fallback
        self._fallback: Optional[CredentialSource] = (_source(options.get("api_key")) or _env(env, fallback.env)) if fallback is not None else None
        oauth = constants.oauth
        self.client_id: Optional[str] = None
        self.client_secret: Optional[str] = None
        if oauth is not None:
            client_id = options.get("client_id") or env.get(oauth.client_id_env)
            client_secret = options.get("client_secret") or env.get(oauth.client_secret_env)
            if isinstance(client_id, str) and client_id and isinstance(client_secret, str) and client_secret:
                self.client_id, self.client_secret = client_id, client_secret

    @property
    def uses_oauth(self) -> bool:
        return self.client_id is not None

    def secrets(self) -> List[str]:
        """Every static credential value, to scrub from messages."""
        out: List[str] = []
        for value in (*self._values.values(), self._fallback, self.client_secret):
            if isinstance(value, str):
                out.append(value)
            elif isinstance(value, BasicPair) and isinstance(value.password, str):
                out.append(value.password)
        return out

    def _has(self, scheme: AuthScheme) -> bool:
        if scheme.id in self._values:
            return True
        return scheme.kind == "bearer" and self.uses_oauth

    def check_construct(self) -> None:
        """Raise MissingCredentialError now when every operation needs a credential and none can be found."""
        if not self._constants.auth_required:
            return
        if self._fallback is not None or self.uses_oauth or any(self._has(scheme) for scheme in self._constants.auth_schemes):
            return
        names = ", ".join(sorted({"api_key", *(option_name(scheme.id) for scheme in self._constants.auth_schemes if scheme.kind != "basic")}))
        raise MissingCredentialError(f"{self._constants.product} needs a credential: pass {names} to the client or set the {self._constants.credential_env} environment variable")

    def plan(self, op: OperationDescriptor) -> List[Placement]:
        """The placements of the first alternative whose every scheme has a value (OR of AND)."""
        required = op.get("auth")
        if required == "none":
            return []
        alternatives: Sequence[Sequence[str]] = self._constants.default_auth if required is None else required
        for alternative in alternatives:
            schemes = [self._constants.scheme(scheme_id) for scheme_id in alternative]
            if schemes and all(scheme is not None and self._has(scheme) for scheme in schemes):
                return [Placement(scheme.kind, scheme.name, self._values.get(scheme.id)) for scheme in schemes if scheme is not None]
        fallback = self._constants.auth_fallback
        if fallback is not None and self._fallback is not None:
            return [Placement(fallback.kind, fallback.name, self._fallback)]
        if not alternatives or any(not group for group in alternatives):
            return []
        wanted = " or ".join(" and ".join(group) for group in alternatives)
        raise MissingCredentialError(f"{op['id']} needs a credential ({wanted}); none was given to the client or found in {self._constants.credential_env}")


def _source(value: object) -> Optional[CredentialSource]:
    if isinstance(value, str):
        return value or None
    if callable(value):
        return value
    return None


def _env(env: Mapping[str, str], name: str) -> Optional[str]:
    value = env.get(name)
    return value if value else None


def _basic(options: Mapping[str, object], env: Mapping[str, str], scheme: AuthScheme, primary: bool) -> Optional[BasicPair]:
    """username and password options, else one `user:password` string: api_key (for the kit's main variable) or
    the scheme's variable. A bare value is the user name with an empty password, the earlier kits' rule."""
    username = _source(options.get("username"))
    password = options.get("password")
    if username is not None:
        return BasicPair(username, _source(password) or "")
    api_key = options.get("api_key") if primary else None
    joined = api_key if isinstance(api_key, str) and api_key else _env(env, scheme.env)
    if joined:
        user, _, secret = joined.partition(":")
        return BasicPair(user, secret)
    return None


def placed(placement: Placement, value: Union[str, Tuple[str, str]]) -> Tuple[Mapping[str, str], List[Tuple[str, str]]]:
    """The headers and the query pairs one resolved credential adds."""
    if placement.kind == "basic":
        user, secret = value if isinstance(value, tuple) else (value, "")
        return {"authorization": "Basic " + base64.b64encode(f"{user}:{secret}".encode()).decode()}, []
    text = value if isinstance(value, str) else value[0]
    if placement.kind == "bearer":
        # A token that already names its scheme ("Basic xyz", "Bearer t") goes verbatim, as in Go and the HTTP oracle.
        return {"authorization": text if " " in text else "Bearer " + text}, []
    if placement.kind == "query":
        return {}, [(placement.name, text)]
    if placement.kind == "cookie":
        return {"cookie": f"{placement.name}={text}"}, []
    return {placement.name.lower(): text}, []
