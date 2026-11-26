# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/http_client_requests.py lines 1-44.
from typing import Any, Dict, List, Mapping, Optional, Tuple, Union

import requests

from resend.http_client import HTTPClient


class RequestsClient(HTTPClient):
    """
    This is the default HTTP client implementation using the requests library.
    """

    def __init__(self, timeout: int = 30):
        self._timeout = timeout

    def request(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str],
        json: Optional[Union[Dict[str, object], List[object]]] = None,
        files: Optional[Dict[str, Any]] = None,
        data: Optional[Dict[str, str]] = None,
    ) -> Tuple[bytes, int, Mapping[str, str]]:
        try:
            if files is not None:
                resp = requests.request(
                    method=method,
                    url=url,
                    headers=headers,
                    files=files,
                    data=data,
                    timeout=self._timeout,
                )
            else:
                resp = requests.request(
                    method=method,
                    url=url,
                    headers=headers,
                    json=json if data is None else None,
                    data=data,
                    timeout=self._timeout,
                )
            return resp.content, resp.status_code, resp.headers
