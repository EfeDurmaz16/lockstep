# Excerpt of replicate/replicate-python@d2956ff9c3e26ef434bc839cc5c87a50c49dfe20 (Apache License 2.0),
# replicate/client.py lines 1-2, 19-25, 40-62, 99-106 and 163-175; docstrings and bodies cut. The deployments_direct and http attributes, the "import ... as" line and the _build_httpx_client signature are written for this test.
import os
from typing import Any, Dict, Optional

import httpx
import replicate.deployment as deployments_module
from replicate.deployment import Deployments


class Client:
    __client: Optional[httpx.Client] = None

    def __init__(
        self,
        api_token: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        timeout: Optional[httpx.Timeout] = None,
        **kwargs,
    ) -> None:
        self._api_token = api_token
        self.poll_interval = float(os.environ.get("REPLICATE_POLL_INTERVAL", "0.5"))
        self.deployments_direct = Deployments(client=self)
        self.http = httpx.Client(base_url=base_url)

    @property
    def deployments(self) -> Deployments:
        return Deployments(client=self)

    def run(
        self,
        ref: str,
        input: Optional[Dict[str, Any]] = None,
        *args,
        use_file_output: Optional[bool] = True,
    ) -> Any:
        ...


def _build_httpx_client(client_type, api_token: Optional[str] = None) -> httpx.Client:
    ...
