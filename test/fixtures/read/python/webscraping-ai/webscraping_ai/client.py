# Excerpt of webscraping-ai/webscraping-ai-python at 5f34b3c1c26e67eb9faa801328b67e32034e80fa, MIT license.
# src/webscraping_ai/client.py lines 3-7, 23, 34-55, 423, 425 and 450-458 (cut after the request).
from typing import Any, List, Mapping, Optional, Type, Union, cast

import httpx


class Client:
    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = DEFAULT_TIMEOUT,
        http_client: Optional[httpx.Client] = None,
    ) -> None:
        if not api_key:
            raise ValueError("api_key is required")
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._owns_client = http_client is None
        self._http = http_client or httpx.Client(
            timeout=timeout,
            headers={"User-Agent": f"webscraping-ai-python/{__version__}"},
        )

    def account(self) -> Any:
        return self._get("/account")

    def _get(self, path: str, **params: Any) -> Any:
        return self._request(path, params)

    def _request(self, path: str, params: Mapping[str, Any]) -> Any:
        request_params = build_params(self._api_key, **params)
        encoded = _query.encode(request_params)
        wrapped: Optional[Exception] = None
        try:
            response = self._http.get(f"{self._base_url}{path}", params=cast(Any, encoded))
