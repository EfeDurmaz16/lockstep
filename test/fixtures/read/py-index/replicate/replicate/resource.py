# Excerpt of replicate/replicate-python@d2956ff9c3e26ef434bc839cc5c87a50c49dfe20 (Apache License 2.0),
# replicate/resource.py lines 1-27, docstrings cut.
import abc
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from replicate.client import Client


class Namespace(abc.ABC):
    _client: "Client"

    def __init__(self, client: "Client") -> None:
        self._client = client
