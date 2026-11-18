# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/__init__.py: lines 1-2, 28 and 80 (one import of each kind the test reads).
import os
from typing import Optional, Union

from .contacts._contacts import Contacts
from .http_client_requests import RequestsClient
from .request import Request
