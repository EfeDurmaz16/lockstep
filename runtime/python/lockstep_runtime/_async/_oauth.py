"""OAuth 2 client credentials: a token cached until shortly before it expires, fetched once at a time."""

from __future__ import annotations

# unasync: async-only
import asyncio
# unasync: end
import base64
# unasync: sync-only
# import threading
# unasync: end
import time
from typing import Optional
from urllib.parse import urlencode

import httpx

from .._errors import AuthProviderError
from .._guards import is_dict

# A token is renewed this many seconds before the server says it expires.
EXPIRY_MARGIN_S = 30.0


class AsyncTokenSource:
    """Fetches and caches a client-credentials access token. Safe to share between concurrent calls."""

    def __init__(self, *, token_url: str, client_id: str, client_secret: str, scopes: tuple[str, ...] = (), http_client: httpx.AsyncClient) -> None:
        self._token_url = token_url
        self._client_id = client_id
        self._client_secret = client_secret
        self._scopes = scopes
        self._http = http_client
        self._token: Optional[str] = None
        self._expires_at: float = 0.0
        self._lock = asyncio.Lock()

    def invalidate(self) -> None:
        """Drop the cached token: the next call fetches a new one (after a 401 on a cached token)."""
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
        form: dict[str, str] = {"grant_type": "client_credentials"}
        if self._scopes:
            form["scope"] = " ".join(self._scopes)
        basic = base64.b64encode(f"{self._client_id}:{self._client_secret}".encode()).decode()
        headers = {"authorization": "Basic " + basic, "content-type": "application/x-www-form-urlencoded", "accept": "application/json"}
        try:
            response = await self._http.post(self._token_url, content=urlencode(form).encode(), headers=headers)
        except httpx.HTTPError as cause:
            raise AuthProviderError("token request failed", cause) from cause
        try:
            payload: object = response.json()
        except ValueError:
            payload = None
        if response.status_code >= 400 or not is_dict(payload):
            raise AuthProviderError(f"token request failed with status {response.status_code}")
        access = payload.get("access_token")
        if not isinstance(access, str) or not access:
            raise AuthProviderError("token response carried no access_token")
        expires_in = payload.get("expires_in")
        lifetime = float(expires_in) if isinstance(expires_in, (int, float)) and not isinstance(expires_in, bool) else 3600.0
        self._token = access
        self._expires_at = time.monotonic() + max(0.0, lifetime - EXPIRY_MARGIN_S)
        return access
