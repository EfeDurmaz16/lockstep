# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/request.py lines 2, 6-7, 19-41, 69-75, 92 and 106-121, the last unwrapped from their try block (headers, error handling and parsing are cut).
from typing import Any, Dict, Generic, List, Optional, Union, cast
import resend
from resend._path import ensure_no_dot_segments

class Request(Generic[T]):
    def __init__(
        self,
        path: str,
        params: ParamsType,
        verb: RequestVerb,
        options: Optional[Dict[str, Any]] = None,
        files: Optional[Dict[str, Any]] = None,
        data: Optional[Dict[str, str]] = None,
    ):
        self.path = path
        self.params = params
        self.verb = verb
        self.options = options
        self.files = files
        self.data = data
        self._response_headers: Dict[str, str] = {}
        self._response_status_code: Optional[int] = None

    def perform(self) -> Union[T, None]:
        ensure_no_dot_segments(self.path)
        data = self.make_request(url=f"{resend.api_url}{self.path}")
        return cast(T, data)

    def perform_with_content(self) -> T:
        resp = self.perform()
        if resp is None:
            raise NoContentError()
        return resp
    def make_request(self, url: str) -> Union[Dict[str, Any], List[Any]]:
        from resend.http_client import HTTPClient

        sync_client = cast(HTTPClient, resend.default_http_client)

        kwargs: Dict[str, Any] = {
            "method": self.verb,
            "url": url,
            "headers": headers,
            "json": json_params,
        }
        if self.files is not None:
            kwargs["files"] = self.files
        if self.data is not None:
            kwargs["data"] = self.data

        content, status_code, resp_headers = sync_client.request(**kwargs)
