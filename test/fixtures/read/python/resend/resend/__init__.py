# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/__init__.py: lines 1-2, 28, 55, 80, 150 and 158-159 (the comments above line 150 are cut).
import os
from typing import Optional, Union
from .contacts._contacts import Contacts
from .http_client_requests import RequestsClient
from .request import Request
default_http_client: ResendHTTPClient = RequestsClient()
api_key = os.environ.get("RESEND_API_KEY")
api_url = os.environ.get("RESEND_API_URL", "https://api.resend.com")
