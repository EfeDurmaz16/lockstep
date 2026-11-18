# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/request.py lines 1-11 and 19-35.
import json
from typing import Any, Dict, Generic, List, Optional, Union, cast

from typing_extensions import Literal, TypeVar

import resend
from resend.exceptions import (NoContentError, ResendError,
                               raise_for_code_and_type)
from resend.response import ResponseDict
from resend.version import get_version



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
