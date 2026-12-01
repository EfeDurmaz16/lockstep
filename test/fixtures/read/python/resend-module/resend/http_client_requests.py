# Excerpt of resend/resend-python at 11cb1ee50a26301182b752f10a88ce029a4e42e8 (2.54.0), MIT license.
# resend/http_client_requests.py lines 1-3, 8 and 13-14 (a transport class the package exports).
from typing import Any, Dict, List, Mapping, Optional, Tuple, Union

import requests


class RequestsClient(HTTPClient):
    def __init__(self, timeout: int = 30):
        self._timeout = timeout
