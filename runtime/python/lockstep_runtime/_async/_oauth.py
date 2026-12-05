"""OAuth 2 client credentials: a token cached until shortly before it expires, fetched once at a time."""

from __future__ import annotations

# unasync: async-only
import asyncio
# unasync: end
import base64
# unasync: sync-only
# import threading
# unasync: end
import json
import time
from typing import Callable, Optional, Tuple
from urllib.parse import urlencode

import httpx

from .._errors import ApiConnectionError, ApiError, ApiTimeoutError
from .._guards import is_dict, is_number

# A token is renewed this many seconds before the server says it expires.
EXPIRY_MARGIN_S = 30.0


class AsyncTokenSource:
    """Fetches and caches a client-credentials access token. Safe to share between concurrent calls."""

    def __init__(self, *, token_url: str, client_id: str, client_secret: str, scopes: Tuple[str, ...], http: Callable[[], httpx.AsyncClient], error: Callable[[httpx.Response, bytes], ApiError]) -> None:
        self._token_url = token_url
        self._client_id = client_id
        self._client_secret = client_secret
        self._scopes = scopes
        self._http = http
        self._error = error
        self._token: Optional[str] = None
        self._expires_at: float = 0.0
        self._lock = asyncio.Lock()

    def invalidate(self) -> None:
        """Drop the cached token: the next call fetches a new one."""
        self._token = None
        self._expires_at = 0.0

    def _fresh(self) -> Optional[str]:
        if self._token is not None and time.monotonic() < self._expires_at:
            return self._token
        return None

    async def token(self) -> str:
        cached = self._fresh()
        if cached is not None:
            return cached
        # Single flight: one fetch at a time; a caller that waited finds the fresh token.
        async with self._lock:
            cached = self._fresh()
            if cached is not None:
                return cached
            return await self._fetch()

    async def _fetch(self) -> str:
        form = {"grant_type": "client_credentials", **({"scope": " ".join(self._scopes)} if self._scopes else {})}
        basic = base64.b64encode(f"{self._client_id}:{self._client_secret}".encode()).decode()
        headers = {"authorization": "Basic " + basic, "content-type": "application/x-www-form-urlencoded", "accept": "application/json"}
        try:
            response = await self._http().post(self._token_url, content=urlencode(form).encode(), headers=headers)
        except httpx.TimeoutException as cause:
            raise ApiTimeoutError("the token request timed out") from cause
        except httpx.TransportError as cause:
            raise ApiConnectionError(f"the token request failed ({type(cause).__name__})") from cause
        if response.status_code >= 400:
            raise self._error(response, response.content)
        try:
            payload: object = json.loads(response.content)
        except ValueError:
            payload = None
        access = payload.get("access_token") if is_dict(payload) else None
        if not isinstance(access, str) or not access:
            raise ApiError("the token response carried no access_token", status=response.status_code)
        expires_in = payload.get("expires_in") if is_dict(payload) else None
        lifetime = float(expires_in) if is_number(expires_in) else 3600.0
        self._token = access
        self._expires_at = time.monotonic() + max(0.0, lifetime - EXPIRY_MARGIN_S)
        return access
